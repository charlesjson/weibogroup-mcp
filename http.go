package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"strings"

	schema "github.com/santhosh-tekuri/jsonschema/v6"
)

var httpClient = &http.Client{CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
var apiErrorCode = regexp.MustCompile("^[A-Z][A-Z0-9_]{0,127}$")

func decode(data []byte, v any) error {
	return decodeReader(bytes.NewReader(data), v)
}

func decodeReader(r io.Reader, v any) error {
	d := json.NewDecoder(r)
	d.UseNumber()
	if err := d.Decode(v); err != nil {
		return err
	}
	if d.Decode(new(any)) != io.EOF {
		return errors.New("invalid trailing data")
	}
	return nil
}

func readLimit(r io.Reader, n int64) ([]byte, error) {
	data, err := io.ReadAll(io.LimitReader(r, n+1))
	if err != nil {
		return nil, errors.New("upstream read failed")
	}
	if int64(len(data)) > n {
		return nil, errors.New("upstream response exceeds byte limit")
	}
	return data, nil
}

type archiveHTTPError struct {
	code   string
	status int
}

func (e *archiveHTTPError) Error() string { return fmt.Sprintf("%s (HTTP %d)", e.code, e.status) }

func (c connection) request(ctx context.Context, method, route string, q url.Values, body []byte, accept string) (*http.Response, error) {
	target := c.BaseURL + route
	if len(q) > 0 {
		target += "?" + q.Encode()
	}
	req, err := http.NewRequestWithContext(ctx, method, target, bytes.NewReader(body))
	if err != nil {
		return nil, errors.New("invalid request")
	}
	req.Header.Set("Authorization", "Bearer "+c.Key)
	req.Header.Set("Accept", accept)
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	resp, err := httpClient.Do(req)
	if err != nil {
		if ctx.Err() != nil {
			return nil, ctx.Err()
		}
		return nil, errors.New("archive API unreachable")
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		defer resp.Body.Close()
		var info struct{ Code string }
		data, _ := readLimit(resp.Body, 4096)
		_ = json.Unmarshal(data, &info)
		if !apiErrorCode.MatchString(info.Code) {
			info.Code = "UPSTREAM_HTTP_ERROR"
		}
		return nil, &archiveHTTPError{code: info.Code, status: resp.StatusCode}
	}
	return resp, nil
}

func collectLeafSchemaErrors(err *schema.ValidationError, seen map[string]struct{}, out *[]string) {
	if err == nil || len(*out) >= 3 {
		return
	}
	if len(err.Causes) > 0 {
		for _, cause := range err.Causes {
			collectLeafSchemaErrors(cause, seen, out)
			if len(*out) >= 3 {
				return
			}
		}
		return
	}
	path := "/" + strings.Join(err.InstanceLocation, "/")
	kw := ""
	if err.ErrorKind != nil {
		kw = strings.Join(err.ErrorKind.KeywordPath(), "/")
	}
	entry := path
	if kw != "" {
		entry += ": " + kw
	}
	if _, ok := seen[entry]; ok {
		return
	}
	seen[entry] = struct{}{}
	*out = append(*out, entry)
}

func describeSchemaError(err error) string {
	var ve *schema.ValidationError
	if !errors.As(err, &ve) {
		return ""
	}
	var out []string
	collectLeafSchemaErrors(ve, map[string]struct{}{}, &out)
	return strings.Join(out, "; ")
}

func (c connection) execute(ctx context.Context, op *operation, args object) (object, error) {
	route := op.Route
	query := url.Values{}
	body := object{}
	for _, b := range op.Bindings {
		v, ok := args[b.Name]
		if !ok {
			continue
		}
		switch b.Location {
		case "path":
			part := fmt.Sprint(v)
			if part == "." || part == ".." {
				return nil, errors.New("invalid path segment")
			}
			route = strings.ReplaceAll(route, "{"+b.Name+"}", url.PathEscape(part))
		case "query":
			if list, ok := v.([]any); ok {
				ss := make([]string, len(list))
				for i, x := range list {
					ss[i] = fmt.Sprint(x)
				}
				if b.Explode != nil && !*b.Explode {
					query.Set(b.Name, strings.Join(ss, ","))
				} else {
					query[b.Name] = ss
				}
			} else {
				query.Set(b.Name, fmt.Sprint(v))
			}
		case "body":
			body[b.Name] = v
		}
	}
	var payload []byte
	if op.Body {
		payload, _ = json.Marshal(body)
	}
	resp, err := c.request(ctx, op.Method, route, query, payload, "application/json")
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	var reader io.Reader = resp.Body
	switch op.Route {
	case "/api/v1/messages", "/api/v1/messages/window", "/api/v1/messages/context", "/api/v1/messages/batch", "/api/v1/posts/read":
		// Decode the transparently decompressed body directly from the connection.
	default:
		data, err := readLimit(resp.Body, 4<<20)
		if err != nil {
			return nil, err
		}
		reader = bytes.NewReader(data)
	}
	var value object
	if decodeReader(reader, &value) != nil || value == nil {
		return nil, errors.New("invalid upstream JSON object")
	}
	if op.output != nil {
		if err := op.output.Validate(value); err != nil {
			if detail := describeSchemaError(err); detail != "" {
				return nil, fmt.Errorf("upstream response does not match archive schema (%s)", detail)
			}
			return nil, errors.New("upstream response does not match archive schema")
		}
	}
	return value, nil
}
