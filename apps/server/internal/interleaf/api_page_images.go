package interleaf

import (
	"encoding/base64"
)

const nativePDFDataURLPrefix = "data:application/pdf;base64,"

// Materialize binary attachments only in the provider wire copy. The original
// messages keep their text and image references for history and compaction.
func pageImageMessages(req completionRequest, messages []toolCompletionMessage) ([]toolCompletionMessage, error) {
	wire := append([]toolCompletionMessage(nil), messages...)
	bytes := 0
	for i, m := range wire {
		hasImages := len(m.PageImages) > 0 || len(m.NativeImages) > 0
		if !hasImages && m.PDF == nil {
			continue
		}
		if hasImages && (!req.Vision || (len(m.PageImages) > 0 && req.PageImageData == nil) || (len(m.NativeImages) > 0 && req.NativeImageData == nil)) {
			return nil, generationError(ErrorCapability, "当前聊天模型未通过图片能力检测，请使用支持读图的模型")
		}
		parts := []map[string]any{{"type": "text", "text": m.Content}}
		if m.PDF != nil {
			if m.Role != "user" || m.PDF.Name == "" || len(m.PDF.Data) == 0 {
				return nil, generationError(ErrorProtocol, "原始 PDF 附件无效")
			}
			parts = append(parts, map[string]any{"type": "file", "file": map[string]any{
				"filename":  m.PDF.Name,
				"file_data": nativePDFDataURLPrefix + base64.StdEncoding.EncodeToString(m.PDF.Data),
			}})
		}
		for _, page := range m.PageImages {
			data, err := req.PageImageData(page)
			if err != nil {
				return nil, err
			}
			bytes += len(data)
			if bytes > 32<<20 {
				return nil, generationError(ErrorLimit, "当前对话图片超过传输上限，请整理上下文后重试")
			}
			parts = append(parts, map[string]any{"type": "text", "text": "[" + page.SourceID + "] " + pageEvidence(page).Text}, map[string]any{"type": "image_url", "image_url": map[string]any{"url": imageData(data), "detail": "high"}})
		}
		for _, im := range m.NativeImages {
			data, err := req.NativeImageData(im)
			if err != nil {
				return nil, err
			}
			bytes += len(data)
			if bytes > 32<<20 {
				return nil, generationError(ErrorLimit, "当前对话图片超过传输上限")
			}
			if im.Hash != "" && sourceKey(string(data)) != im.Hash {
				return nil, generationError(ErrorProtocol, "图片来源已改变")
			}
			mime := im.MIME
			if mime != "image/png" && mime != "image/jpeg" && mime != "image/webp" {
				return nil, generationError(ErrorProtocol, "图片格式无效")
			}
			parts = append(parts, map[string]any{"type": "text", "text": "[" + im.SourceID + "] " + im.Label}, map[string]any{"type": "image_url", "image_url": map[string]any{"url": "data:" + mime + ";base64," + base64.StdEncoding.EncodeToString(data), "detail": "high"}})
		}
		wire[i].NativeImages = nil
		wire[i].PageImages = nil
		wire[i].PDF = nil
		wire[i].Content = parts
	}
	return wire, nil
}
