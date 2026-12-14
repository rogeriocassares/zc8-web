package kron

import (
	"encoding/json"
	"log"
	"slices"
	"strings"
	"time"

	"github.com/zc8-io/zc8/packages/go-parse/record"
)

// ParseKS3000WiFi parses KS3000 WiFi JSON payloads.
func ParseKS3000WiFi(message, deviceID, deviceModel string) []record.SensorDataRecord {
	return parseKS3000WiFi(message, deviceID, deviceModel)
}

func parseKS3000WiFi(message, deviceID, deviceModel string) []record.SensorDataRecord {
	var msgs []Message
	if err := json.Unmarshal([]byte(message), &msgs); err != nil || len(msgs) == 0 {
		// The meter also publishes its logs and command answers (Command ID 0000123/0000124, Kron's MQTT manual rev 3.2
		// §2, §7.4) on the same topic, in formats the manual doesn't give: not readings.
		log.Printf("[kron] ParseKS3000WiFi[%s]: not a readings message (%v)", deviceID, err)
		return nil
	}
	// Readings are the entry whose variable is "data" (manual §4: "Variable: sempre preenchida com a string data").
	i := slices.IndexFunc(msgs, func(m Message) bool { return m.Variable == "data" })
	if i < 0 {
		return nil
	}
	entry := msgs[i]
	t, err := time.Parse("2006-01-02 15:04:05", entry.Time)
	if err != nil {
		log.Printf("[kron] ParseKS3000WiFi[%s]: timestamp error (%v), using now", deviceID, err)
		t = time.Now().UTC()
	}
	return buildRecords(entry.Metadata, strings.ToLower(deviceModel), deviceID, "custom", t)
}
