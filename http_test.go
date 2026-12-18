package main

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func loadSearchMessagesOperation(t *testing.T) *operation {
	t.Helper()
	var ops []operation
	if err := json.Unmarshal(catalog, &ops); err != nil {
		t.Fatalf("unmarshal catalog: %v", err)
	}
	for i := range ops {
		op := &ops[i]
		if op.Tool.Name != "searchMessages" {
			continue
		}
		var err error
		op.input, err = compileSpec(op.Tool.Name, op.Tool.InputSchema)
		if err != nil {
			t.Fatalf("compile input schema: %v", err)
		}
		op.output, err = compileSpec(op.Tool.Name+"Result", allowAdditiveResponseFields(op.Response))
		if err != nil {
			t.Fatalf("compile output schema: %v", err)
		}
		return op
	}
	t.Fatal("searchMessages operation missing from catalog")
	return nil
}

func validSearchMessagesResponse() map[string]any {
	return map[string]any{
		"messages": []any{
			map[string]any{
				"accountId":        "8014516591",
				"groupId":          "4761715839862414",
				"groupName":        "Test Group",
				"messageId":        "101",
				"messageTime":      1797300000,
				"senderUid":        "2081464793",
				"senderName":       "Alice",
				"senderAvatarUrl":  nil,
				"senderProfileUrl": nil,
				"content":          "漏洞奖金讨论",
				"messageType":      321,
				"subType":          nil,
				"mediaType":        0,
				"recallStatus":     nil,
				"isRecalled":       false,
				"isSystem":         false,
				"messageKind":      "user_message",
				"assets":           []any{},
			},
		},
		"nextCursor": nil,
		"pagination": map[string]any{
			"complete":             true,
			"pagesFetched":         1,
			"returnedMessageCount": 1,
			"truncated":            false,
		},
		"search": map[string]any{
			"appliedMode":            "lexical",
			"candidateLimit":         nil,
			"candidateSetTruncated":  false,
			"embeddingModel":         nil,
			"fallbackReason":         nil,
			"lexicalCandidateCount":  10,
			"requestedMode":          "lexical",
			"semanticApplied":        false,
			"semanticCandidateCount": 0,
			"tookMs":                 451,
		},
	}
}

func TestAllowAdditiveResponseFieldsAndStrictInput(t *testing.T) {
	op := loadSearchMessagesOperation(t)

	// Input schema must remain strict against unknown arguments.
	if err := op.input.Validate(map[string]any{"accountId": "8014516591", "unexpectedArg": true}); err == nil {
		t.Fatal("expected input validation to reject unknown argument")
	}

	// Additive fields on response objects must be accepted.
	payload := validSearchMessagesResponse()
	payload["search"].(map[string]any)["futureMetric"] = 42
	payload["messages"].([]any)[0].(map[string]any)["futureField"] = "extra"
	if err := op.output.Validate(payload); err != nil {
		t.Fatalf("expected additive response fields to pass validation, got: %v", err)
	}

	// Required fields, types, and numeric bounds must still be enforced.
	badMissing := validSearchMessagesResponse()
	delete(badMissing, "pagination")
	if err := op.output.Validate(badMissing); err == nil {
		t.Fatal("expected missing required pagination field to fail validation")
	}

	badType := validSearchMessagesResponse()
	badType["messages"].([]any)[0].(map[string]any)["isSystem"] = "not-a-bool"
	if err := op.output.Validate(badType); err == nil {
		t.Fatal("expected wrong message field type to fail validation")
	}

	badBounds := validSearchMessagesResponse()
	badBounds["search"].(map[string]any)["indexCoverage"] = 1.5
	if err := op.output.Validate(badBounds); err == nil {
		t.Fatal("expected out-of-range indexCoverage to fail validation")
	}
}

func TestDescribeSchemaErrorIsStructuralAndRedactsValues(t *testing.T) {
	op := loadSearchMessagesOperation(t)

	badBounds := validSearchMessagesResponse()
	badBounds["search"].(map[string]any)["indexCoverage"] = 1.5
	err := op.output.Validate(badBounds)
	if err == nil {
		t.Fatal("expected validation error")
	}
	detail := describeSchemaError(err)
	if !strings.Contains(detail, "/search/indexCoverage") {
		t.Fatalf("expected /search/indexCoverage in detail, got %q", detail)
	}
	if strings.Contains(detail, "1.5") {
		t.Fatalf("expected numeric value not to appear in detail, got %q", detail)
	}

	badContent := validSearchMessagesResponse()
	badContent["messages"].([]any)[0].(map[string]any)["messageTime"] = "SENSITIVE_SECRET_TEXT"
	err = op.output.Validate(badContent)
	if err == nil {
		t.Fatal("expected validation error for string messageTime")
	}
	detail = describeSchemaError(err)
	if !strings.Contains(detail, "/messages/0/messageTime") {
		t.Fatalf("expected /messages/0/messageTime in detail, got %q", detail)
	}
	if strings.Contains(detail, "SENSITIVE_SECRET_TEXT") {
		t.Fatalf("schema error detail leaked response value: %q", detail)
	}

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(badContent)
	}))
	defer srv.Close()

	conn := connection{BaseURL: srv.URL, Key: "wg_ai_" + strings.Repeat("x", 43)}
	_, execErr := conn.execute(context.Background(), op, object{"accountId": "8014516591"})
	if execErr == nil {
		t.Fatal("expected execute to fail schema validation")
	}
	msg := execErr.Error()
	if !strings.HasPrefix(msg, "upstream response does not match archive schema (") {
		t.Fatalf("unexpected error message: %q", msg)
	}
	if !strings.Contains(msg, "/messages/0/messageTime") || strings.Contains(msg, "SENSITIVE_SECRET_TEXT") {
		t.Fatalf("unexpected execute schema error detail: %q", msg)
	}
}
