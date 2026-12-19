package controller

import (
	"fmt"
	"maps"
	"net/http"
	"net/url"
	"slices"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/model"

	"github.com/gin-gonic/gin"
)

const (
	sidebarAdsOptionKey    = "console_setting.sidebar_ads"
	sidebarAdsSlotCount    = 3
	sidebarAdsMaxTextRunes = 60
)

// sidebarAdsMutationMutex serializes in-process read-modify-write updates of
// the stored sidebar ads option (operator PUT and ad order approval), so an
// approval cannot lose a concurrent full replacement of the same option.
var sidebarAdsMutationMutex sync.Mutex

// SidebarAds is the persisted and publicly returned shape of
// console_setting.sidebar_ads. Every read pads both slot lists to exactly
// three entries, drops expired manual_expires entries and keeps only known
// slot keys in rentable.
type SidebarAds struct {
	Images        []SidebarAdsImage `json:"images"`
	Texts         []SidebarAdsText  `json:"texts"`
	ManualExpires map[string]int64  `json:"manual_expires"`
	Rentable      []string          `json:"rentable"`
}

type SidebarAdsImage struct {
	Image string `json:"image"`
	URL   string `json:"url"`
}

type SidebarAdsText struct {
	Text string `json:"text"`
	URL  string `json:"url"`
}

type sidebarAdsImageInput struct {
	Image string `json:"image"`
	URL   string `json:"url"`
}

type sidebarAdsTextInput struct {
	Text string `json:"text"`
	URL  string `json:"url"`
}

type sidebarAdsUpdateRequest struct {
	Images        []sidebarAdsImageInput `json:"images"`
	Texts         []sidebarAdsTextInput  `json:"texts"`
	ManualExpires map[string]int64       `json:"manual_expires"`
	Rentable      []string               `json:"rentable"`
}

var sidebarAdsSlotKeys = map[string]struct{}{
	"image_1": {},
	"image_2": {},
	"image_3": {},
	"text_1":  {},
	"text_2":  {},
	"text_3":  {},
}

func isValidSidebarAdsSlot(slot string) bool {
	_, ok := sidebarAdsSlotKeys[slot]
	return ok
}

func emptySidebarAds() SidebarAds {
	return SidebarAds{
		Images:        make([]SidebarAdsImage, sidebarAdsSlotCount),
		Texts:         make([]SidebarAdsText, sidebarAdsSlotCount),
		ManualExpires: make(map[string]int64),
		Rentable:      make([]string, 0),
	}
}

// isSafeSidebarAdsURL accepts an empty string, a site-relative path ("/...")
// or an absolute http(s) URL. Other schemes (javascript:, data:, ...) and
// protocol-relative URLs are rejected.
func isSafeSidebarAdsURL(raw string) bool {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return true
	}
	if strings.Contains(raw, "\\") {
		return false
	}
	if strings.IndexFunc(raw, func(r rune) bool { return r <= 0x20 || r == 0x7f }) >= 0 {
		return false
	}
	if strings.HasPrefix(raw, "/") {
		if strings.HasPrefix(raw, "//") {
			return false
		}
		parsed, err := url.Parse(raw)
		return err == nil && parsed.Scheme == "" && parsed.Host == "" && parsed.User == nil
	}
	parsed, err := url.Parse(raw)
	if err != nil {
		return false
	}
	scheme := strings.ToLower(parsed.Scheme)
	if scheme != "http" && scheme != "https" {
		return false
	}
	return parsed.Host != ""
}

// normalizeSidebarAds is the read-side lenient normalizer: malformed or unsafe
// content is dropped instead of failing the public request.
func normalizeSidebarAds(raw SidebarAds, now time.Time) SidebarAds {
	normalized := emptySidebarAds()
	nowUnix := now.Unix()
	// An expired manual expiry takes the slot offline: its content is not
	// returned even though the expired timestamp itself is dropped from the
	// map. A malformed non-positive timestamp is treated the same way.
	expiredSlot := func(slot string) bool {
		expires, ok := raw.ManualExpires[slot]
		return ok && expires <= nowUnix
	}
	for i := range sidebarAdsSlotCount {
		if i >= len(raw.Images) {
			break
		}
		if expiredSlot(fmt.Sprintf("image_%d", i+1)) {
			continue
		}
		image := strings.TrimSpace(raw.Images[i].Image)
		link := strings.TrimSpace(raw.Images[i].URL)
		if image != "" && isSafeSidebarAdsURL(image) && isSafeSidebarAdsURL(link) {
			normalized.Images[i] = SidebarAdsImage{Image: image, URL: link}
		}
	}
	for i := range sidebarAdsSlotCount {
		if i >= len(raw.Texts) {
			break
		}
		if expiredSlot(fmt.Sprintf("text_%d", i+1)) {
			continue
		}
		text := strings.TrimSpace(raw.Texts[i].Text)
		link := strings.TrimSpace(raw.Texts[i].URL)
		if text != "" && utf8.RuneCountInString(text) <= sidebarAdsMaxTextRunes && isSafeSidebarAdsURL(link) {
			normalized.Texts[i] = SidebarAdsText{Text: text, URL: link}
		}
	}
	for slot, expires := range raw.ManualExpires {
		if isValidSidebarAdsSlot(slot) && expires > nowUnix {
			normalized.ManualExpires[slot] = expires
		}
	}
	seen := make(map[string]bool, len(raw.Rentable))
	for _, rawSlot := range raw.Rentable {
		slot := strings.TrimSpace(rawSlot)
		if !isValidSidebarAdsSlot(slot) || seen[slot] {
			continue
		}
		seen[slot] = true
		normalized.Rentable = append(normalized.Rentable, slot)
	}
	return normalized
}

// validateSidebarAdsUpdate enforces the strict write-side contract: the payload
// must be a JSON object with correct field types, at most 3 image and 3 text
// slots, safe URLs, text within 60 runes, future manual_expires on known slots
// and known rentable slots. Duplicate rentable slots are de-duplicated.
func validateSidebarAdsUpdate(request sidebarAdsUpdateRequest, now time.Time) (SidebarAds, error) {
	if len(request.Images) > sidebarAdsSlotCount {
		return SidebarAds{}, common.NewMessage("Sidebar ads support at most 3 image slots")
	}
	if len(request.Texts) > sidebarAdsSlotCount {
		return SidebarAds{}, common.NewMessage("Sidebar ads support at most 3 text slots")
	}

	normalized := emptySidebarAds()
	for i := range sidebarAdsSlotCount {
		var slot sidebarAdsImageInput
		if i < len(request.Images) {
			slot = request.Images[i]
		}
		image := strings.TrimSpace(slot.Image)
		link := strings.TrimSpace(slot.URL)
		if image == "" {
			if link != "" {
				return SidebarAds{}, common.NewMessage("Sidebar ads image slot #{{index}} has a URL but no image", map[string]any{"index": i + 1})
			}
			continue
		}
		if !isSafeSidebarAdsURL(image) {
			return SidebarAds{}, common.NewMessage("Sidebar ads image slot #{{index}} has an invalid or unsafe image URL", map[string]any{"index": i + 1})
		}
		if !isSafeSidebarAdsURL(link) {
			return SidebarAds{}, common.NewMessage("Sidebar ads image slot #{{index}} has an invalid or unsafe URL", map[string]any{"index": i + 1})
		}
		normalized.Images[i] = SidebarAdsImage{Image: image, URL: link}
	}

	for i := range sidebarAdsSlotCount {
		var slot sidebarAdsTextInput
		if i < len(request.Texts) {
			slot = request.Texts[i]
		}
		text := strings.TrimSpace(slot.Text)
		link := strings.TrimSpace(slot.URL)
		if text == "" {
			if link != "" {
				return SidebarAds{}, common.NewMessage("Sidebar ads text slot #{{index}} has a URL but no text", map[string]any{"index": i + 1})
			}
			continue
		}
		if utf8.RuneCountInString(text) > sidebarAdsMaxTextRunes {
			return SidebarAds{}, common.NewMessage("Sidebar ads text slot #{{index}} cannot exceed {{max}} characters", map[string]any{"index": i + 1, "max": sidebarAdsMaxTextRunes})
		}
		if !isSafeSidebarAdsURL(link) {
			return SidebarAds{}, common.NewMessage("Sidebar ads text slot #{{index}} has an invalid or unsafe URL", map[string]any{"index": i + 1})
		}
		normalized.Texts[i] = SidebarAdsText{Text: text, URL: link}
	}

	nowUnix := now.Unix()
	for _, slot := range slices.Sorted(maps.Keys(request.ManualExpires)) {
		if !isValidSidebarAdsSlot(slot) {
			return SidebarAds{}, common.NewMessage("Sidebar ads manual_expires contains an invalid slot: {{slot}}", map[string]any{"slot": slot})
		}
		if request.ManualExpires[slot] <= nowUnix {
			return SidebarAds{}, common.NewMessage("Sidebar ads manual_expires for slot {{slot}} must be a future Unix timestamp", map[string]any{"slot": slot})
		}
		normalized.ManualExpires[slot] = request.ManualExpires[slot]
	}

	seen := make(map[string]bool, len(request.Rentable))
	for _, rawSlot := range request.Rentable {
		slot := strings.TrimSpace(rawSlot)
		if !isValidSidebarAdsSlot(slot) {
			return SidebarAds{}, common.NewMessage("Sidebar ads rentable contains an invalid slot: {{slot}}", map[string]any{"slot": slot})
		}
		if seen[slot] {
			continue
		}
		seen[slot] = true
		normalized.Rentable = append(normalized.Rentable, slot)
	}
	return normalized, nil
}

// GetSidebarAds returns the normalized sidebar ad configuration to anonymous
// visitors. Missing or malformed stored JSON yields empty defaults rather than
// an error, and no other option value is exposed.
func GetSidebarAds(c *gin.Context) {
	common.OptionMapRWMutex.RLock()
	stored := common.OptionMap[sidebarAdsOptionKey]
	common.OptionMapRWMutex.RUnlock()

	var raw SidebarAds
	if strings.TrimSpace(stored) != "" {
		if err := common.UnmarshalJsonStr(stored, &raw); err != nil {
			raw = SidebarAds{}
		}
	}
	common.ApiSuccess(c, normalizeSidebarAds(raw, time.Now()))
}

// UpdateSidebarAds validates and persists the sidebar ad configuration. It is
// mounted behind RootAuth; invalid payloads are rejected with 400 so an
// operator sees exactly what to fix instead of silently saved truncation.
func UpdateSidebarAds(c *gin.Context) {
	sidebarAdsMutationMutex.Lock()
	defer sidebarAdsMutationMutex.Unlock()

	var request *sidebarAdsUpdateRequest
	if err := common.DecodeJson(c.Request.Body, &request); err != nil || request == nil {
		common.ApiErrorStatus(c, http.StatusBadRequest, common.NewMessage("Invalid sidebar ads payload"))
		return
	}
	normalized, err := validateSidebarAdsUpdate(*request, time.Now())
	if err != nil {
		common.ApiErrorStatus(c, http.StatusBadRequest, err)
		return
	}
	encoded, err := common.Marshal(normalized)
	if err != nil {
		common.ApiErrorStatus(c, http.StatusInternalServerError, common.NewMessage("Failed to save sidebar ads"))
		return
	}
	if err := model.UpdateOption(sidebarAdsOptionKey, string(encoded)); err != nil {
		common.ApiErrorStatus(c, http.StatusInternalServerError, common.NewMessage("Failed to save sidebar ads"))
		return
	}
	// Same redaction as UpdateOption: record the changed option name only, never
	// the image URLs or text content.
	recordManageAudit(c, "option.update", map[string]any{"key": sidebarAdsOptionKey})
	common.ApiSuccess(c, normalized)
}
