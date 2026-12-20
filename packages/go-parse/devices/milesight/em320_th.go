// Reference: https://github.com/Milesight-IoT/SensorDecoders/tree/main/em-series
// (em320-th, em320-th-v2, em320-th-v3 decoder.js -- the channel/type pairs below are theirs).
//
// EM320-TH: Milesight's temperature and humidity sensor (LoRaWAN). Readings use the classic Milesight pairs, the same
// as AM103 / EM300: battery 0x01/0x75, temperature 0x03/0x67 (int16 LE ÷10), humidity 0x04/0x68 (uint8 ÷2); firmware
// v3 also sends humidity as 0x04/0x9A (uint16 LE ÷10). v3 alarms carry the value that tripped them: temperature
// threshold 0x83/0x67 and mutation 0x93/0x67, humidity threshold 0x84/0x9A (or 0x84/0x68) and mutation 0x94/0x9A (or
// 0x94/0x68) -- read as readings, the alarm flags themselves not written. Error sentinels (temperature 0x8001-0x8003,
// humidity 0xFFFF / 0xFF) are no reading. History records (0x20/0xCE: 7 bytes in v1, 9 in v3) are not decoded: the
// shared TLV table can't tell their length without the model (see channelTypeOverride).
package milesight

import (
	"time"

	"github.com/zc8-io/zc8/packages/go-parse/record"
)

const dmEM320 = "em320"

func em320Temp(d []byte) (float64, bool) {
	raw := le16(d)
	if raw >= 0x8001 && raw <= 0x8003 { // collection_err / lower_range_err / over_range_err
		return 0, false
	}
	return float64(int16(raw)) / 10.0, true
}

func em320RH16(d []byte) (float64, bool) {
	raw := le16(d)
	if raw == 0xFFFF {
		return 0, false
	}
	return float64(raw) / 10.0, true
}

func em320RH8(d []byte) (float64, bool) {
	if d[0] == 0xFF {
		return 0, false
	}
	return float64(d[0]) / 2.0, true
}

func decodeEM320TH(entries []TLV, deviceID, provider string, ts time.Time) []record.SensorDataRecord {
	const dm = dmEM320
	st := record.ST
	var out []record.SensorDataRecord
	add := func(t string, v float64, ok bool) {
		if ok {
			out = append(out, record.NewFloat(t, dm, deviceID, provider, v, ts))
		}
	}
	for _, e := range entries {
		switch {
		case e.Channel == 0x01 && e.Type == 0x75:
			add(st.BatteryLevel, float64(e.Data[0]), true)
		case (e.Channel == 0x03 || e.Channel == 0x83 || e.Channel == 0x93) && e.Type == 0x67:
			v, ok := em320Temp(e.Data)
			add(st.AirTemp, v, ok)
		case (e.Channel == 0x04 || e.Channel == 0x84 || e.Channel == 0x94) && e.Type == 0x9A:
			v, ok := em320RH16(e.Data)
			add(st.AirRH, v, ok)
		case (e.Channel == 0x04 || e.Channel == 0x84 || e.Channel == 0x94) && e.Type == 0x68:
			v, ok := em320RH8(e.Data)
			add(st.AirRH, v, ok)
		}
	}
	return out
}

// DecodeEM320TH decodes EM320-TH binary payloads from LoRaWAN uplinks.
func DecodeEM320TH(payload []byte, deviceID, provider string, ts time.Time) []record.SensorDataRecord {
	return decodeEM320TH(ParseMilesightTLV(payload), deviceID, provider, ts)
}
