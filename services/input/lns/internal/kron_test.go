package internal

import (
	"slices"
	"testing"
	"time"
)

func TestKronSubject(t *testing.T) {
	dev := "01a20d00000070008000000000000001"
	if d, ok := KronSubject("kron." + dev); !ok || d != dev {
		t.Fatalf("kron.{device}: %q %v", d, ok)
	}
	for _, s := range []string{"kron", "kron." + dev + ".x", "lns." + dev, "kron.zz20d00000070008000000000000001", "kron.abc"} {
		if _, ok := KronSubject(s); ok {
			t.Fatalf("%q accepted", s)
		}
	}
}

func TestKronEnvelopeAndTypes(t *testing.T) {
	dev, org := "01a20d00000070008000000000000001", "0198aaaabbbbccccddddeeeeffff0000"
	// Kron's MQTT manual rev 3.2 §5 example
	data := []byte(`[{"variable":"data","time":"2019-01-21 17:07:03","metadata":{"U0":220.00,"I0":5.00,"EA":0.00,"CE":1}}]`)
	subject, env := KronEnvelope(org, dev, data, time.Unix(0, 0))
	if subject != "ingest."+org+"."+dev || env.Provider != "custom" || env.DeviceModel != "ks3000_wifi" || string(env.Raw) != string(data) {
		t.Fatalf("envelope %s %+v", subject, env)
	}
	if _, again := KronEnvelope(org, dev, data, time.Now()); again.EventID != env.EventID {
		t.Fatal("a repeated message keeps its event id (JetStream dedup)")
	}
	types := KronSensorTypes(dev, data)
	slices.Sort(types)
	if !slices.Equal(types, []string{"current_i_avg", "energy_a_plus", "error_code", "voltage_u_ll_avg"}) {
		t.Fatalf("types %v", types)
	}
	if got := KronSensorTypes(dev, []byte(`{"0000123":{"id":"123456"}}`)); len(got) != 0 {
		t.Fatalf("a command answer carries no readings: %v", got)
	}
	for _, topic := range []string{"ks-01/0000123/reply"} {
		if !commandTopic.MatchString(topic) {
			t.Fatalf("%s refused", topic)
		}
	}
	for _, topic := range []string{"ks-01/+/reply", "ks-01/a.b/reply", "ingest/x/y", "ks-01/1/reply/x"} {
		if commandTopic.MatchString(topic) {
			t.Fatalf("%s accepted", topic)
		}
	}
}
