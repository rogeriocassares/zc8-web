package internal

import "testing"

func TestTopicDevice(t *testing.T) {
	const p = "device/+/telemetry"
	for topic, want := range map[string]string{
		"device/01a20d00-0000-7000-8000-00000000c0de/telemetry": "01a20d0000007000800000000000c0de",
		"device/01A20D0000007000800000000000C0DE/telemetry":     "01a20d0000007000800000000000c0de",
	} {
		if got, ok := TopicDevice(p, topic); !ok || got != want {
			t.Fatalf("%s: %q %v", topic, got, ok)
		}
	}
	for _, topic := range []string{
		"device/a84041000181c0de/telemetry", // a LoRaWAN DevEUI: not a zc8 device id
		"device/01a20d00-0000-7000-8000-00000000c0de/status",
		"device/01a20d00-0000-7000-8000-00000000c0de/telemetry/x",
		"other/01a20d00-0000-7000-8000-00000000c0de/telemetry",
		"device/zz9b08df-26e7-7506-a5f6-916b2bef24f4/telemetry",
	} {
		if _, ok := TopicDevice(p, topic); ok {
			t.Fatalf("%s accepted", topic)
		}
	}
}
