package interleaf

import (
	"bytes"
	"database/sql"
	"errors"
	"image"
	_ "image/jpeg"
	"image/png"
	"io"
	"net/http"
	"path"
	"regexp"
	"strings"
	"unicode"
)

const (
	maxChatImageBytes  = 16 << 20
	maxChatImagePixels = 32_000_000
)

var chatImageUploadID = regexp.MustCompile(`^upload-[a-f0-9]{32}$`)
var errChatImageTooLarge = errors.New("chat image exceeds size limit")

type chatImageBuffer struct{ bytes.Buffer }

func (b *chatImageBuffer) Write(data []byte) (int, error) {
	if len(data) > maxChatImageBytes-b.Len() {
		return 0, errChatImageTooLarge
	}
	return b.Buffer.Write(data)
}

func (s *Server) uploadChatImage(w http.ResponseWriter, r *http.Request) {
	documentID := r.PathValue("id")
	query := r.URL.Query()
	sessionID := query.Get("session")
	if sessionID == "" {
		fail(w, http.StatusBadRequest, "请选择图片附件所属的会话")
		return
	}
	if _, err := s.Store.chatSession(documentID, sessionID); err != nil {
		fail(w, http.StatusNotFound, "会话不存在")
		return
	}
	data, err := io.ReadAll(http.MaxBytesReader(w, r.Body, maxChatImageBytes))
	if err != nil {
		var tooLarge *http.MaxBytesError
		if errors.As(err, &tooLarge) {
			fail(w, http.StatusRequestEntityTooLarge, "图片附件过大")
			return
		}
		fail(w, http.StatusBadRequest, "图片附件不可读")
		return
	}
	config, format, err := image.DecodeConfig(bytes.NewReader(data))
	if err != nil || (format != "png" && format != "jpeg") || config.Width <= 0 || config.Height <= 0 || config.Width > maxChatImagePixels/config.Height {
		fail(w, http.StatusBadRequest, "请上传尺寸有效的 PNG 或 JPEG 图片")
		return
	}
	decoded, _, err := image.Decode(bytes.NewReader(data))
	if err != nil {
		fail(w, http.StatusBadRequest, "图片附件已损坏")
		return
	}
	var pngData chatImageBuffer
	if err = png.Encode(&pngData, decoded); err != nil {
		if errors.Is(err, errChatImageTooLarge) {
			fail(w, http.StatusRequestEntityTooLarge, "转换后的图片附件过大")
			return
		}
		fail(w, http.StatusBadRequest, "无法转换图片附件")
		return
	}
	ctx, finish, err := s.beginDocumentTask(r.Context(), documentID)
	if err != nil {
		fail(w, http.StatusNotFound, "文档已不可用")
		return
	}
	defer finish()
	attachment := ImageAttachment{ID: "upload-" + id(), Label: uploadedImageLabel(query.Get("name")), Kind: "upload"}
	err = s.Store.DB.QueryRowContext(ctx, `INSERT INTO chat_images(id,session_id,label,data)
		SELECT ?,id,?,? FROM chat_sessions WHERE id=? AND document_id=? RETURNING id`, attachment.ID, attachment.Label, pngData.Bytes(), sessionID, documentID).Scan(&attachment.ID)
	if errors.Is(err, sql.ErrNoRows) {
		fail(w, http.StatusNotFound, "会话不存在")
		return
	}
	if err != nil {
		fail(w, http.StatusInternalServerError, "无法保存图片附件")
		return
	}
	respond(w, http.StatusCreated, attachment)
}

func uploadedImageLabel(name string) string {
	name = path.Base(strings.ReplaceAll(name, "\\", "/"))
	name = strings.Map(func(r rune) rune {
		if unicode.IsControl(r) || unicode.Is(unicode.Cf, r) {
			return -1
		}
		return r
	}, name)
	name = strings.TrimSpace(name)
	if name == "" || name == "." || name == ".." || name == "/" {
		return "图片附件"
	}
	if runes := []rune(name); len(runes) > 160 {
		return string(runes[:160])
	}
	return name
}
