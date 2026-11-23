package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"unicode/utf8"

	"github.com/modelcontextprotocol/go-sdk/mcp"
)

var archivePartCursor = regexp.MustCompile(`^[0-9a-f]{24}_[1-9][0-9]{0,9}$`)

func (a archive) readMessagePart(ctx context.Context, conn connection, args object) (*mcp.CallToolResult, error) {
	cursor, _ := args["cursor"].(string)
	// Old cursors refer to the legacy JSON serialization; finish them with that reader.
	if cursor != "" && !strings.HasPrefix(cursor, "p1_") {
		return a.legacyMessagePart(ctx, conn, args)
	}
	key := pick(args, "accountId", "groupId", "messageId")
	field, _ := args["field"].(string)
	if field == "" {
		field = "content"
	}
	raw := args["raw"] == true
	bind := func(value string) string { return digest([]any{conn.BaseURL, conn.Key, key, field, raw, value}) }
	q := url.Values{}
	for k, v := range key {
		q.Set(k, v.(string))
	}
	q.Set("field", field)
	q.Set("raw", strconv.FormatBool(raw))
	size := intVal(args, "partBytes", 64<<10)
	q.Set("partBytes", strconv.Itoa(size))
	if expected, ok := args["expectedContentHash"].(string); ok {
		q.Set("expectedContentHash", expected)
	}
	start := 0
	if cursor != "" {
		scope, value, ok := strings.Cut(strings.TrimPrefix(cursor, "p1_"), "_")
		if !ok || !archivePartCursor.MatchString(value) || bind(value) != scope {
			return nil, errors.New("MESSAGE_PART_STALE: restart the message from the first part")
		}
		_, offset, _ := strings.Cut(value, "_")
		start, _ = strconv.Atoi(offset)
		q.Set("cursor", value)
	}
	resp, err := conn.request(ctx, "GET", "/api/v1/messages/part", q, nil, "application/json")
	if err != nil {
		var httpErr *archiveHTTPError
		if cursor == "" && errors.As(err, &httpErr) && httpErr.status == 404 && (httpErr.code == "UPSTREAM_HTTP_ERROR" || httpErr.code == "FST_ERR_NOT_FOUND") {
			return a.legacyMessagePart(ctx, conn, args)
		}
		return nil, err
	}
	defer resp.Body.Close()
	// A JSON character can occupy six wire bytes (for example an escaped NUL).
	data, err := readLimit(resp.Body, int64(6*min(size, 1<<20))+int64(len(q.Encode()))+16384)
	if err != nil {
		return nil, err
	}
	var part struct {
		MessageKey                     map[string]string
		Field                          string
		StartByte, EndByte, TotalBytes *int
		Text                           *string
		NextCursor                     *string
	}
	if err := json.Unmarshal(data, &part); err != nil || part.Text == nil || part.StartByte == nil || part.EndByte == nil || part.TotalBytes == nil || part.Field != field {
		return nil, errors.New("invalid message part response")
	}
	for k, v := range key {
		if part.MessageKey[k] != v {
			return nil, errors.New("unexpected message key in part response")
		}
	}
	end, total := *part.EndByte, *part.TotalBytes
	if *part.StartByte != start || end < start || end > total || end-start != len(*part.Text) || end-start > size || (end < total) != (part.NextCursor != nil) {
		return nil, errors.New("inconsistent message part boundaries")
	}
	var next any
	if part.NextCursor != nil {
		value := *part.NextCursor
		if end == start || !archivePartCursor.MatchString(value) || !strings.HasSuffix(value, "_"+strconv.Itoa(end)) {
			return nil, errors.New("invalid message part continuation")
		}
		next = "p1_" + bind(value) + "_" + value
	}
	return textResult(object{"messageKey": key, "field": field, "startByte": start, "endByte": end, "totalBytes": total, "text": *part.Text, "nextCursor": next}), nil
}

func (a archive) legacyMessagePart(ctx context.Context, conn connection, args object) (*mcp.CallToolResult, error) {
	key := pick(args, "accountId", "groupId", "messageId")
	raw := args["raw"] == true
	field, _ := args["field"].(string)
	if field == "" {
		field = "content"
	}
	v, err := conn.execute(ctx, a.ops["getMessagesBatch"], object{"keys": []any{key}, "raw": raw})
	if err != nil {
		return nil, err
	}
	rows := v["messages"].([]any)
	if len(rows) != 1 {
		return nil, errors.New("MESSAGE_NOT_FOUND: the requested message is unavailable")
	}
	row := rows[0].(object)
	for k, want := range key {
		if row[k] != want {
			return nil, errors.New("unexpected message key in batch response")
		}
	}
	body, _ := row["content"].(string)
	if expected, ok := args["expectedContentHash"].(string); ok && expected != sha([]byte(body))[:16] {
		return nil, errors.New("MESSAGE_PART_STALE: the message changed since the list page was read")
	}
	if field == "messageJson" {
		b, err := json.Marshal(row)
		if err != nil {
			return nil, err
		}
		body = string(b)
	}
	// Each part is re-authorized through the archive. Bind offsets to both the
	// requested representation and its contents so edits cannot splice versions.
	scope := digest([]any{conn.BaseURL, conn.Key, key, field, raw, sha([]byte(body))})
	start := 0
	if cursor, ok := args["cursor"].(string); ok {
		token, offset, found := strings.Cut(cursor, "_")
		start, err = strconv.Atoi(offset)
		if !found || token != scope || err != nil || start <= 0 || start >= len(body) || !utf8.RuneStart(body[start]) {
			return nil, errors.New("MESSAGE_PART_STALE: restart the message from the first part")
		}
	}
	// Part size is a client preference in source UTF-8 bytes.
	end := start + min(intVal(args, "partBytes", 64<<10), len(body)-start)
	for end < len(body) && !utf8.RuneStart(body[end]) {
		end--
	}
	var next any
	if end < len(body) {
		next = fmt.Sprintf("%s_%d", scope, end)
	}
	return textResult(object{"messageKey": key, "field": field, "startByte": start, "endByte": end, "totalBytes": len(body), "text": body[start:end], "nextCursor": next}), nil
}
