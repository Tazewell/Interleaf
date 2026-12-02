package interleaf

import (
	"encoding/base64"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"testing"
)

func TestNativePDFWireSendsOriginalAndCropTogether(t *testing.T) {
	pdf := []byte("%PDF-1.7\nprivate original fixture\n%%EOF")
	pixels := []byte("formula crop fixture")
	pdfData := base64.StdEncoding.EncodeToString(pdf)
	pixelData := base64.StdEncoding.EncodeToString(pixels)
	const question = "Explain this formula."
	const filename = "private-original.pdf"
	for _, protocol := range []string{"openai", "anthropic"} {
		t.Run(protocol, func(t *testing.T) {
			filePart := map[string]any{"type": "file", "file": map[string]any{"filename": filename, "file_data": "data:application/pdf;base64," + pdfData}}
			imagePart := map[string]any{"type": "image_url", "image_url": map[string]any{"url": "data:image/png;base64," + pixelData, "detail": "high"}}
			if protocol == "anthropic" {
				filePart = map[string]any{"type": "document", "source": map[string]any{"type": "base64", "media_type": "application/pdf", "data": pdfData}}
				imagePart = map[string]any{"type": "image", "source": map[string]any{"type": "base64", "media_type": "image/png", "data": pixelData}}
			}
			wantParts := []map[string]any{
				{"type": "text", "text": question}, filePart,
				{"type": "text", "text": "[attachment:formula] Formula crop"}, imagePart,
			}
			provider := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				var payload struct {
					Messages []struct {
						Role    string          `json:"role"`
						Content json.RawMessage `json:"content"`
					} `json:"messages"`
				}
				if err := json.NewDecoder(r.Body).Decode(&payload); err != nil || len(payload.Messages) == 0 {
					t.Errorf("missing provider messages: %v", err)
					http.Error(w, "missing provider messages", http.StatusBadRequest)
					return
				}
				last := payload.Messages[len(payload.Messages)-1]
				var parts []map[string]any
				if err := json.Unmarshal(last.Content, &parts); err != nil || last.Role != "user" || !reflect.DeepEqual(parts, wantParts) {
					t.Errorf("PDF and crop content parts differ: %s (role %q, %v)", last.Content, last.Role, err)
				}
				w.Header().Set("Content-Type", "text/event-stream")
				fmt.Fprint(w, nativeFixtureFrame(protocol, "answer"))
			}))
			t.Cleanup(provider.Close)
			messages := []toolCompletionMessage{
				{Role: "system", Content: "Answer using the original."},
				{Role: "user", Content: question, PDF: &nativePDFInput{Name: filename, Data: pdf}, NativeImages: []nativeToolImage{{SourceID: "attachment:formula", MIME: "image/png", Label: "Formula crop"}}},
			}
			req := completionRequest{Model: "test", Vision: true, NativeImageData: func(nativeToolImage) ([]byte, error) { return pixels, nil }}
			result, err := toolCompletion(t.Context(), APIConnection{URL: provider.URL, Protocol: protocol}, req, messages, nil)
			if err != nil || result.Text != "answer [S1]" {
				t.Fatalf("provider completion failed: %q (%v)", result.Text, err)
			}
			stored := jsonText(messages)
			if messages[1].Content != question || strings.Contains(stored, filename) || strings.Contains(stored, pdfData) || strings.Contains(stored, "file_data") {
				t.Fatalf("provider encoding leaked into the original message: %s", stored)
			}
		})
	}
}

func TestNativePDFWireRejectsOversizeAnthropicRequest(t *testing.T) {
	messages := []toolCompletionMessage{{Role: "user", Content: []any{
		map[string]any{"type": "file", "file": map[string]any{"filename": "fixture.pdf", "file_data": "data:application/pdf;base64,JVBERg=="}},
	}}}
	payload := map[string]any{"padding": strings.Repeat("x", 128_000_000)}
	_, err := nativeAnthropicCompletion(t.Context(), APIConnection{}, completionRequest{}, payload, messages, nil)
	if errorKind(err) != ErrorLimit || !strings.Contains(err.Error(), "原始 PDF") {
		t.Fatalf("expected an actionable PDF request size error, got %v", err)
	}
}
