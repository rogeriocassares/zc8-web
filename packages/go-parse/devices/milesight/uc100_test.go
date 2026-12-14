package milesight

import (
	"encoding/hex"
	"math"
	"testing"
	"time"

	"github.com/zc8-io/zc8/packages/go-parse/record"
)

func TestDecodeUC100_ModbusTypes(t *testing.T) {
	payload := []byte{
		0xFF, 0x19, 0x00, 0x02, 0x02, 0xD2, 0x04, // chn1: uint16 1234
		0xFF, 0x19, 0x01, 0x02, 0x82, 0x9C, 0xFF, // chn2: int16 -100
		0xFF, 0x19, 0x02, 0x04, 0x05, 0x00, 0x00, 0xBC, 0x41, // chn3: float32 23.5
		0xFF, 0x19, 0x03, 0x01, 0x00, 0x01, // chn4: coil/on-off, on
		0xFF, 0x19, 0x04, 0x01, 0x01, 0x01, // chn5: type1 (=on/off on UC100), on
	}

	records := DecodeUC100(payload, "dev-1", "chirpstackv4", time.Now())
	byChn := map[int]struct {
		valueType string
		f         *float64
		i         *int64
		b         *bool
	}{}
	for _, r := range records {
		byChn[r.ModbusChannel] = struct {
			valueType string
			f         *float64
			i         *int64
			b         *bool
		}{r.ValueType, r.ValueFloat, r.ValueInt, r.ValueBool}
	}

	if len(records) != 5 {
		t.Fatalf("expected 5 records, got %d: %+v", len(records), records)
	}
	if got := byChn[1]; got.valueType != "int" || got.i == nil || *got.i != 1234 {
		t.Errorf("chn1: got %+v, want int 1234", got)
	}
	if got := byChn[2]; got.valueType != "int" || got.i == nil || *got.i != -100 {
		t.Errorf("chn2: got %+v, want int -100", got)
	}
	if got := byChn[3]; got.valueType != "float" || got.f == nil || *got.f != 23.5 {
		t.Errorf("chn3: got %+v, want float 23.5", got)
	}
	if got := byChn[4]; got.valueType != "bool" || got.b == nil || *got.b != true {
		t.Errorf("chn4: got %+v, want bool true", got)
	}
	// UC100 firmware treats data_type 1 the same as 0 (on/off) — unlike UC300,
	// which treats it as a signed/unsigned 8-bit integer. See uc300_test.go.
	if got := byChn[5]; got.valueType != "bool" || got.b == nil || *got.b != true {
		t.Errorf("chn5 (data_type=1): got %+v, want bool true (UC100 on/off)", got)
	}

	for _, r := range records {
		if r.SensorType != "" {
			t.Errorf("chn%d: expected empty SensorType (resolved later from device_channels.json), got %q", r.ModbusChannel, r.SensorType)
		}
		if r.DeviceModel != "uc100" {
			t.Errorf("chn%d: DeviceModel = %q, want uc100", r.ModbusChannel, r.DeviceModel)
		}
	}
}

func TestDecodeUC100_HalfWordTypesReadFirstHalfRegardless(t *testing.T) {
	// UC100 firmware reads only the first 2 of 4 value bytes for every one of
	// data_type 8/9/10/11 — unlike UC300, which splits 8/10 (first half) from
	// 9/11 (second half). value=AA BB CC DD, LE first half = 0xBBAA=48042.
	for _, dataType := range []byte{0x08, 0x09, 0x0A, 0x0B} {
		payload := []byte{0xFF, 0x19, 0x00, 0x04, dataType, 0xAA, 0xBB, 0xCC, 0xDD}
		records := DecodeUC100(payload, "dev-1", "chirpstackv4", time.Now())
		if len(records) != 1 || records[0].ValueInt == nil || *records[0].ValueInt != 48042 {
			t.Errorf("data_type=0x%02X: got %+v, want int 48042", dataType, records)
		}
	}
}

func TestDecodeUC100_ModbusReadError_NoRecord(t *testing.T) {
	payload := []byte{0xFF, 0x15, 0x00} // modbus_chn_id=0 -> channel 1, read error
	records := DecodeUC100(payload, "dev-1", "chirpstackv4", time.Now())
	if len(records) != 0 {
		t.Errorf("expected no records for a read-error entry, got %+v", records)
	}
}

// A real UC100 v2 uplink (fPort 132) from a Kron Mult-K Série 2 whose channels are read with quantity 2: every
// channel arrives twice, offset 0 = the configured register, offset 1 = the next float. Channel 6 (EA+, register
// 200) offset 1 is the same value as channel 7 (ER+, register 202) offset 0 -- what proves the offset's meaning.
func TestDecodeUC100_V2QuantityTwoKeepsBothOffsets(t *testing.T) {
	payload, _ := hex.DecodeString("f97300820000f9730107ab656143f9730127f7416143f9730207849ef242f973022700000000f973030735463847f9730327257d6946f9730407cb3f7f3ff9730427d0ef7c3ff973050766eb084af9730527ca409647f9730607ca409647f9730627c3686ac0f97307071cf862c5f9730727d31f13c5f9730807f7e96f42f973082776ea6f42")
	recs := DecodeUC100(payload, "dev", "chirpstackv4", time.Unix(0, 0))
	if len(recs) != 17 {
		t.Fatalf("records = %d, want 17 (channel 1 once, channels 2-9 twice)", len(recs))
	}
	type key struct{ ch, off int }
	got := map[key]record.SensorDataRecord{}
	for _, r := range recs {
		got[key{r.ModbusChannel, r.ModbusOffset}] = r
	}
	if r := got[key{1, 0}]; r.ValueInt == nil || *r.ValueInt != 0 {
		t.Fatalf("channel 1 (error code, int16) = %+v", r)
	}
	near := func(k key, want float64) {
		r := got[k]
		if r.ValueFloat == nil || math.Abs(*r.ValueFloat-want) > 0.01 {
			t.Fatalf("channel %d offset %d = %+v, want %v", k.ch, k.off, r.ValueFloat, want)
		}
	}
	near(key{2, 0}, 225.397) // U0
	near(key{6, 0}, 2243289.5)
	near(key{6, 1}, 76929.578) // register 202 ...
	near(key{7, 0}, 76929.578) // ... = channel 7
	near(key{9, 0}, 59.978)
}
