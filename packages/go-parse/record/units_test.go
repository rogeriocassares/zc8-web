package record

import (
	"os"
	"reflect"
	"testing"
)

// Codes reports every sensor_type code in ST.
func TestEveryTypeHasAUnitEntry(t *testing.T) {
	codes := Codes()
	if len(codes) < 100 {
		t.Fatalf("ST has only %d codes: reflection broke?", len(codes))
	}
	for _, c := range codes {
		u, ok := Units[c]
		if !ok {
			t.Errorf("%s: no entry in Units (units.go)", c)
			continue
		}
		if u.Kind == KindQuantity && u.Unit == "" && u.Note == "" {
			t.Errorf("%s: a quantity needs a unit (or a note saying where it comes from)", c)
		}
		if u.Kind != KindQuantity && u.Kind != KindRaw && u.Unit != "" {
			t.Errorf("%s: kind %s takes no unit", c, u.Kind)
		}
	}
	in := map[string]bool{}
	for _, c := range codes {
		in[c] = true
	}
	for c := range Units {
		if !in[c] {
			t.Errorf("%s: in Units but not a code in ST", c)
		}
	}
}

func TestCodesAreST(t *testing.T) {
	v := reflect.ValueOf(ST)
	if len(Codes()) != v.NumField() {
		t.Fatalf("Codes() = %d, ST has %d fields", len(Codes()), v.NumField())
	}
}

// apps/api's copy must be what this table generates (go run ./packages/go-parse/cmd/vocabulary).
func TestAPIVocabularyIsCurrent(t *testing.T) {
	const path = "../../../apps/api/src/registry/sensor-vocabulary.json"
	got, err := os.ReadFile(path)
	if err != nil {
		t.Skipf("no %s here (module built alone): %v", path, err)
	}
	want, _ := VocabularyJSON()
	if string(got) != string(want) {
		t.Fatalf("%s is stale: run `go run ./packages/go-parse/cmd/vocabulary > apps/api/src/registry/sensor-vocabulary.json` from the repo root", path)
	}
}

func TestPersonalTypesExist(t *testing.T) {
	for _, c := range personalTypes {
		if _, ok := Units[c]; !ok {
			t.Errorf("%s: personal, but no such sensor type", c)
		}
	}
	if !IsPersonal("people_count") || IsPersonal("air_temp") {
		t.Fatal("IsPersonal is wrong")
	}
}

func TestSupplyTypesExist(t *testing.T) {
	utilities := map[string]bool{"energy": true, "water": true, "gas": true, "any": true}
	roles := map[string]bool{"total": true, "rate": true, "condition": true}
	for c, v := range supplyTypes {
		if _, ok := Units[c]; !ok {
			t.Errorf("%s: supply, but no such sensor type", c)
		}
		if !utilities[v[0]] || !roles[v[1]] {
			t.Errorf("%s: bad supply %v", c, v)
		}
	}
	if u, r := Supply("energy_a_plus"); u != "energy" || r != "total" {
		t.Fatal("Supply is wrong")
	}
	if u, _ := Supply("air_temp"); u != "" {
		t.Fatal("air_temp is no supply")
	}
}
