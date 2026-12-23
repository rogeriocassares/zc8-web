package milesight

import (
	"encoding/hex"
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/zc8-io/zc8/packages/go-parse/record"
)

// D153: frames built per each model's decoder.js (github.com/Milesight-IoT/SensorDecoders), the expected values worked
// out from its formulas (scale, sign, bit layout). Every reading is "type[#index]=value".
func readings(r []record.SensorDataRecord) string {
	var out []string
	for _, x := range r {
		k := x.SensorType
		if x.DeviceIndex != 0 {
			k = fmt.Sprintf("%s#%d", k, x.DeviceIndex)
		}
		switch {
		case x.ValueFloat != nil:
			out = append(out, fmt.Sprintf("%s=%g", k, *x.ValueFloat))
		case x.ValueInt != nil:
			out = append(out, fmt.Sprintf("%s=%d", k, *x.ValueInt))
		case x.ValueBool != nil:
			out = append(out, fmt.Sprintf("%s=%t", k, *x.ValueBool))
		}
	}
	return strings.Join(out, " ")
}

func TestD153Decoders(t *testing.T) {
	ts := time.Unix(1_800_000_000, 0)
	cases := []struct{ model, frame, want string }{
		{"WS558", "0374e208" + "0480d2040000" + "05815f" + "0683a0860100" + "07c9e803" + "0831ff05",
			"voltage_u_ln_avg=227.4 power_p_total=1234 power_factor=0.95 energy_a_plus=100 current_i_avg=1 " +
				"switch_status#1=true switch_status#2=false switch_status#3=true switch_status#4=false switch_status#5=false switch_status#6=false switch_status#7=false switch_status#8=false"},
		// x: 500 >> 1 = 250 -> 2.5; y: 0xFE0D = -499 >> 1 = -250 -> -2.5; z: 0x464A = 17994 >> 1 = 8997 -> 89.97
		{"EM320_TILT", "017564" + "03d4f4010dfe4a46", "battery_level=100 tilt_x=2.5 tilt_y=-2.5 tilt_z=89.97"},
		{"WS302", "017550" + "055b05c201b8011a02", "battery_level=80 sound_level=45 sound_level_eq=44 sound_level_max=53.8"},
		{"WS156", "017558" + "ff34030102", "battery_level=88 press_type#3=2"}, // button 3, event 2 = long press
		{"WS301", "01755a" + "030001" + "040001", "battery_level=90 door_open=true tamper_status=1"},
		{"WS202", "01755a" + "030001" + "040000", "battery_level=90 pir_status=true daylight=false"},
		{"WS513", "0374d808" + "048064000000" + "058163" + "06831e000000" + "07c9c201" + "087001" + "0967f300",
			"voltage_u_ln_avg=226.4 power_p_total=100 power_factor=0.99 energy_a_plus=0.03 current_i_avg=0.45 switch_status=true internal_temp=24.3"},
		{"WS513", "0967fdff", ""}, // 0xFFFD = no temperature sensor
		{"WS523", "ff3fff" + "0374dc08" + "08700f", "power_outage=true voltage_u_ln_avg=226.8 switch_status=true"},
		{"WS501", "ff2911", "switch_status=true"},
		{"WS501", "0374dc00" + "04800a000000" + "058162" + "068305000000" + "07c90200", // v4: V, W, %, kWh, A
			"voltage_u_ln_avg=220 power_p_total=10 power_factor=0.98 energy_a_plus=5 current_i_avg=2"},
		{"CT101", "039739300000" + "0498e803" + "09671301" + "106310270000" + "8498d0076400f40101",
			"current_total=123.45 current_i_avg=10 internal_temp=27.5 energy_a_plus=100 current_i_avg=5"},
		{"EM300_TH", "017564" + "036710ff" + "046871", "battery_level=100 air_temp=-24 air_rh=56.5"},
		{"EM300_SLD", "017564" + "03671001" + "046860" + "050001", "battery_level=100 air_temp=27.2 air_rh=48 water_leak=true"},
		{"EM300_MCS", "017564" + "03671001" + "046860" + "060001", "battery_level=100 air_temp=27.2 air_rh=48 door_open=true"},
		{"WT201", "0367fa00" + "0467e600" + "05e762" + "088e01" + "096880", "air_temp=25 target_temp=23 hvac_mode=2 hvac_on=true air_rh=64"},
		{"EM400_TLD", "017564" + "03671001" + "04820c03" + "050001", "battery_level=100 air_temp=27.2 distance=780 device_position=1"},
		{"EM400_UDL", "84822c0101", "distance=300"},
		{"EM400_MUD", "04822c01", "distance=300"},
		{"EM410_RDL", "017564" + "03671001" + "0482b80b" + "050000" + "06c738ff", "battery_level=100 air_temp=27.2 distance=3000 device_position=0 radar_rssi=-2"},
		{"EM410_RDL", "b482fdff01", ""}, // a distance exception (no target) is no reading
		// a device-information frame first, then a reading: both read; an unknown channel stops, what came before stays
		{"WS301", "ff0110" + "ff166136f48361923101" + "030000" + "ee0001", "door_open=false"},
	}
	for _, c := range cases {
		b, err := hex.DecodeString(c.frame)
		if err != nil {
			t.Fatal(err)
		}
		model, sub, _ := strings.Cut(c.model, "_")
		if got := readings(Decode(model, sub, b, "d", "chirpstack", ts)); got != c.want {
			t.Errorf("%s %s:\n got %s\nwant %s", c.model, c.frame, got, c.want)
		}
	}
}

// Every reading's sensor type is in the vocabulary.
func TestD153SensorTypesKnown(t *testing.T) {
	known := record.AllSensorTypes()
	for key := range specDecoders {
		for _, x := range specDecoders[key]([]byte{0x01, 0x75, 0x10}, "d", "x", time.Now()) {
			if !known[x.SensorType] {
				t.Errorf("%s: unknown sensor type %s", key, x.SensorType)
			}
		}
	}
}
