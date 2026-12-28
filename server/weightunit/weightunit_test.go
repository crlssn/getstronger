package weightunit_test

import (
	"testing"

	"github.com/stretchr/testify/require"

	"github.com/crlssn/getstronger/server/weightunit"
)

func TestConversions(t *testing.T) {
	t.Parallel()

	require.InDelta(t, 100.0, weightunit.ToKilograms(100, string(weightunit.Kilograms)), 0.001)
	require.InEpsilon(t, 45.36, weightunit.ToKilograms(100, string(weightunit.Pounds)), 0.001)
	require.InEpsilon(t, 100.0, weightunit.FromKilograms(45.36, string(weightunit.Pounds)), 0.001)
}

// Every hundredth of a pound, the finest weight the app shows, has to come back
// as it was typed: a lift is not something to be a little off about.
func TestPoundsSurviveTheRoundTrip(t *testing.T) {
	t.Parallel()

	const heaviestInHundredths = 1000 * 100
	for hundredths := -heaviestInHundredths; hundredths <= heaviestInHundredths; hundredths++ {
		entered := float64(hundredths) / 100
		stored := weightunit.ToKilograms(entered, string(weightunit.Pounds))
		if restored := weightunit.FromKilograms(stored, string(weightunit.Pounds)); restored != entered {
			t.Fatalf("%v lb came back as %v lb", entered, restored)
		}
	}
}

func TestNormalizeDefaultsToKilograms(t *testing.T) {
	t.Parallel()

	require.Equal(t, weightunit.Kilograms, weightunit.Normalize(""))
	require.Equal(t, weightunit.Kilograms, weightunit.Normalize("stone"))
	require.Equal(t, weightunit.Pounds, weightunit.Normalize("lb"))
}
