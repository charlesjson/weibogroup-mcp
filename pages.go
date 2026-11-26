package main

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"maps"
	"strconv"

	"github.com/modelcontextprotocol/go-sdk/mcp"
)

func pick(v object, keys ...string) object {
	out := object{}
	for _, k := range keys {
		if x, ok := v[k]; ok {
			out[k] = x
		}
	}
	return out
}
func intVal(v object, k string, fallback int) int {
	if n, ok := v[k].(json.Number); ok {
		x, e := n.Float64()
		if e == nil {
			return int(x)
		}
	}
	if n, ok := v[k].(int); ok {
		return n
	}
	return fallback
}
func project(messages []any, full bool) []any {
	result := make([]any, 0, len(messages))
	for _, item := range messages {
		if full {
			result = append(result, item)
			continue
		}
		m := maps.Clone(item.(object))
		for _, key := range []string{"senderAvatarUrl", "senderProfileUrl", "rawJson", "search"} {
			delete(m, key)
		}
		if quote, ok := m["quote"].(object); ok {
			m["quote"] = pick(quote, "messageId", "sender", "text")
		}
		if assets, ok := m["assets"].([]any); ok {
			out := make([]any, 0, len(assets))
			for _, a := range assets {
				out = append(out, pick(a.(object), "accountId", "groupId", "messageId", "assetType", "assetKey", "url", "title"))
			}
			m["assets"] = out
		}
		result = append(result, m)
	}
	return result
}
func digest(v any) string { b, _ := json.Marshal(v); return sha(b)[:24] }

type pageCursor struct {
	Scope, Snapshot string
	Offset          int
}

func (a archive) messagePage(ctx context.Context, c connection, op *operation, name string, args object) (*mcp.CallToolResult, error) {
	full := args["detail"] == "full" || args["raw"] == "1"
	presentation := object{"detail": "full", "messageTextTruncated": false}
	if !full {
		presentation["detail"] = "compact"
		presentation["omittedFields"] = []string{"senderAvatarUrl", "senderProfileUrl", "rawJson", "search", "assets.metadata", "quote.nested", "quote.quotedContent"}
		presentation["detailTool"] = "getMessagesBatch"
	}
	limit := intVal(args, "limit", 10)
	if args["afterMessageTime"] != nil && args["afterMessageId"] == nil {
		return nil, errors.New("afterMessageTime requires afterMessageId")
	}
	if args["beforeMessageId"] != nil && args["afterMessageId"] != nil {
		return nil, errors.New("beforeMessageId and afterMessageId are mutually exclusive")
	}
	if name == "getMessageContext" {
		for _, k := range []string{"before", "after"} {
			if args[k] == nil {
				args[k] = 5
			}
		}
		if args["raw"] == nil {
			args["raw"] = "0"
		}
		return contextPage(ctx, c, op, args, full, presentation)
	}
	var connectionID string
	if name == "searchMessages" {
		connectionID = digest([]string{c.BaseURL, c.Key})
		if supplied, ok := args["cursor"].(string); ok {
			raw, err := a.cursors.resolve(connectionID, supplied)
			if err != nil {
				return nil, err
			}
			args["cursor"] = raw
		}
	}
	args["limit"] = limit
	v, err := c.execute(ctx, op, args)
	if err != nil {
		return nil, err
	}
	messages := v["messages"].([]any)
	v["messages"] = project(messages, full)
	v["presentation"] = presentation
	if name == "searchMessages" {
		p := v["pagination"].(object)
		more := v["nextCursor"] != nil
		if raw, ok := v["nextCursor"].(string); ok {
			p["resumeCursor"] = raw
			v["nextCursor"] = a.cursors.remember(connectionID, raw)
		}
		p["complete"] = !more && p["complete"] != false && p["truncated"] != true
		p["truncated"] = more || p["truncated"] == true
		p["returnedMessageCount"] = len(messages)
	} else {
		dir, field, index := "older", "beforeMessageId", 0
		if args["afterMessageId"] != nil {
			dir, field, index = "newer", "afterMessageId", len(messages)-1
		}
		p := object{"direction": dir, "returnedMessageCount": len(messages), "hasMore": nil, "continuation": nil}
		if len(messages) < limit {
			p["hasMore"] = false
		}
		if len(messages) > 0 {
			next := pick(args, "accountId", "groupId", "senderUid", "detail", "raw", "limit")
			anchor := messages[index].(object)
			next[field] = anchor["messageId"]
			if dir == "newer" && args["afterMessageTime"] != nil {
				next["afterMessageTime"] = anchor["messageTime"]
				if next["afterMessageTime"] == nil {
					next["afterMessageTime"] = 0
				}
			}
			p["continuation"] = next
		}
		v["pagination"] = p
	}
	return textResult(v), nil
}
func contextPage(ctx context.Context, c connection, op *operation, args object, full bool, presentation object) (*mcp.CallToolResult, error) {
	scope := digest([]any{pick(args, "accountId", "groupId", "messageId", "raw"), strconv.Itoa(intVal(args, "before", 5)), strconv.Itoa(intVal(args, "after", 5)), full})
	cursor := pageCursor{Scope: scope}
	encoded, continuing := args["pageCursor"].(string)
	if continuing {
		b, err := base64.RawURLEncoding.DecodeString(encoded)
		if err != nil || json.Unmarshal(b, &cursor) != nil || cursor.Scope != scope || cursor.Offset <= 0 {
			return nil, errors.New("invalid pageCursor for this window")
		}
	}
	v, err := c.execute(ctx, op, args)
	if err != nil {
		return nil, err
	}
	all := v["messages"].([]any)
	snapshot := digest(all)
	if continuing && (cursor.Snapshot != snapshot || cursor.Offset >= len(all)) {
		return nil, errors.New("CONTEXT_PAGE_STALE: restart at the first page")
	}
	start := cursor.Offset
	count := min(intVal(args, "pageSize", 10), len(all)-start)
	end := start + count
	page := all[start:end]
	more := end < len(all)
	included := false
	for _, m := range page {
		if m.(object)["messageId"] == args["messageId"] {
			included = true
		}
	}
	v["messages"] = project(page, full)
	v["presentation"] = presentation
	v["nextPageCursor"] = nil
	if more {
		b, _ := json.Marshal(pageCursor{scope, snapshot, end})
		v["nextPageCursor"] = base64.RawURLEncoding.EncodeToString(b)
	}
	v["pagination"] = object{"scope": "requested-context-window", "complete": !more, "truncated": more, "returnedMessageCount": count, "totalMessageCount": len(all), "targetIncluded": included}
	return textResult(v), nil
}
