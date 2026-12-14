package kron

import (
	"testing"
	"time"
)

// Replies to downlinks (CFG / COIL / HRR / HRW) are ASCII and must never become readings.
func TestKS3000LoRaCommandRepliesAreNotReadings(t *testing.T) {
	for _, reply := range []string{`"COMM":OK`, "HRR:40001,0000803f0000803F0000000f0028", "HRW:40001,7"} {
		if recs := DecodeKS3000LORA([]byte(reply), "dev", "chirpstackv4", time.Unix(0, 0)); len(recs) != 0 {
			t.Fatalf("%q decoded as %d readings", reply, len(recs))
		}
	}
	// the manual's measurement example still decodes (10 quantities)
	frame := []byte{0xB0, 0x0A, 0xFF, 0x80, 0x7F, 0xBB, 0x5F, 0x04, 0x42, 0xF8, 0xE6, 0x09, 0x42, 0x46, 0x51, 0x0C, 0x42, 0x6F, 0x66, 0x10, 0x45, 0xAD, 0x89, 0x15, 0x45, 0x4A, 0x00, 0x18, 0x45, 0xC0, 0xD1, 0x1C, 0x3F, 0x66, 0x66, 0x2E, 0x49, 0xBC, 0xF4, 0x2F, 0x49, 0x89, 0x46, 0xFF, 0x3F, 0x80, 0x00}
	if recs := DecodeKS3000LORA(frame, "dev", "chirpstackv4", time.Unix(0, 0)); len(recs) != 10 {
		t.Fatalf("manual example: %d readings, want 10", len(recs))
	}
}
