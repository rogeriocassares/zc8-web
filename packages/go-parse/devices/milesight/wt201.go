package milesight

import (
	"time"

	"github.com/zc8-io/zc8/packages/go-parse/record"
)

// WT201 smart thermostat, wt-series/wt201/wt201-decoder.js and wt201-v2: 03 67 room temperature, 04 67 target
// temperature (int16 /10 °C), 05 e7 control mode in bits 0-1 (0 heat, 1 em heat, 2 cool, 3 auto: the same in both
// versions), 08 8e system on/off, 09 68 humidity (/2 %). Fan and control status bytes map differently in v1 and v2 and
// are skipped. 83 67 = temperature + alarm byte: 3 bytes (v1's decoder advances 2, v2's 3 -- the frame has 3).
var specWT201 = spec{
	{0x03, 0x67}: 2, {0x04, 0x67}: 2, {0x0B, 0x67}: 2, {0x05, 0xE7}: 1, {0x06, 0xE8}: 1, {0x07, 0xBC}: 1, {0x07, 0xE9}: 1,
	{0x08, 0x8E}: 1, {0x09, 0x68}: 1, {0x0A, 0x6E}: 1, {0xFF, 0xCB}: 3, {0x83, 0x67}: 3, {0xB3, 0x67}: 1, {0xB9, 0x68}: 1,
	{0x20, 0xCE}: 8,
}

func decodeWT201(entries []TLV, deviceID, provider string, ts time.Time) []record.SensorDataRecord {
	st := record.ST
	e := newEmit("wt201", deviceID, provider, ts)
	for _, t := range entries {
		switch [2]byte{t.Channel, t.Type} {
		case [2]byte{0x03, 0x67}, [2]byte{0x83, 0x67}:
			e.f(st.AirTemp, float64(int16(le16(t.Data)))/10)
		case [2]byte{0x04, 0x67}:
			e.f(st.TargetTemp, float64(int16(le16(t.Data)))/10)
		case [2]byte{0x05, 0xE7}:
			e.i(st.HVACMode, int64(t.Data[0]&0x03))
		case [2]byte{0x08, 0x8E}:
			e.b(st.HVACOn, t.Data[0] == 1)
		case [2]byte{0x09, 0x68}:
			e.f(st.AirRH, float64(t.Data[0])/2)
		}
	}
	return e.out
}

// DecodeWT201 decodes WT201 binary payloads from LoRaWAN uplinks.
func DecodeWT201(payload []byte, deviceID, provider string, ts time.Time) []record.SensorDataRecord {
	return decodeWT201(parseSpec(payload, specWT201), deviceID, provider, ts)
}
