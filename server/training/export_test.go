package training_test

import (
	"archive/zip"
	"bytes"
	"encoding/csv"
	"encoding/json"
	"errors"
	"io"
	"testing"
	"time"

	"github.com/gofrs/uuid/v5"
	"github.com/stretchr/testify/require"

	"github.com/crlssn/getstronger/server/distanceunit"
	"github.com/crlssn/getstronger/server/training"
	"github.com/crlssn/getstronger/server/weightunit"
)

func TestHistoryExport_WriteArchive(t *testing.T) {
	t.Parallel()

	workoutID := uuid.Must(uuid.NewV4())
	startedAt := time.Date(2026, time.March, 4, 17, 30, 0, 0, time.UTC)
	sets := []*training.LoggedSet{
		{
			WorkoutID:         workoutID,
			WorkoutName:       `Push, "heavy"`,
			WorkoutStartedAt:  startedAt,
			WorkoutFinishedAt: startedAt.Add(time.Hour),
			ExerciseName:      "Bänkpress",
			SetNumber:         1,
			Reps:              5,
			Weight:            45.36,
		},
		{
			WorkoutID:         workoutID,
			WorkoutName:       `Push, "heavy"`,
			WorkoutStartedAt:  startedAt,
			WorkoutFinishedAt: startedAt.Add(time.Hour),
			ExerciseName:      "Run",
			SetNumber:         2,
			Distance:          5,
			DurationSeconds:   1500,
		},
	}

	tests := []struct {
		name         string
		weightUnit   weightunit.Unit
		distanceUnit distanceunit.Unit
		weight       string
		distance     string
	}{
		{"metric", weightunit.Kilograms, distanceunit.Kilometers, "45.36", "5"},
		{"imperial", weightunit.Pounds, distanceunit.Miles, "100", "3.11"},
	}

	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			t.Parallel()

			files := archiveFiles(t, training.NewHistoryExport(sets, test.weightUnit, test.distanceUnit))

			require.Equal(t, [][]string{
				{
					"workoutId", "workout", "startedAt", "finishedAt", "exercise", "set", "reps",
					"weight", "weightUnit", "distance", "distanceUnit", "durationSeconds",
				},
				{
					workoutID.String(), `Push, "heavy"`, "2026-03-04T17:30:00Z", "2026-03-04T18:30:00Z", "Bänkpress", "1", "5",
					test.weight, string(test.weightUnit), "0", string(test.distanceUnit), "0",
				},
				{
					workoutID.String(), `Push, "heavy"`, "2026-03-04T17:30:00Z", "2026-03-04T18:30:00Z", "Run", "2", "0",
					"0", string(test.weightUnit), test.distance, string(test.distanceUnit), "1500",
				},
			}, csvRows(t, files["training-history.csv"]))

			var document struct {
				Sets []map[string]any `json:"sets"`
			}
			require.NoError(t, json.Unmarshal(files["training-history.json"], &document))
			require.Len(t, document.Sets, len(sets))
			require.Equal(t, "Bänkpress", document.Sets[0]["exercise"])
			require.Equal(t, string(test.weightUnit), document.Sets[0]["weightUnit"])
			require.Equal(t, string(test.distanceUnit), document.Sets[1]["distanceUnit"])
			require.InDelta(t, 1500, document.Sets[1]["durationSeconds"], 0)
		})
	}
}

// An athlete who has logged nothing still gets files another tool can read.
func TestHistoryExport_WriteArchiveWithoutSets(t *testing.T) {
	t.Parallel()

	files := archiveFiles(t, training.NewHistoryExport(nil, weightunit.Kilograms, distanceunit.Kilometers))

	require.Len(t, csvRows(t, files["training-history.csv"]), 1, "only the header")
	require.JSONEq(t, `{"sets":[]}`, string(files["training-history.json"]))
}

var errDiskFull = errors.New("disk full")

// fullDisk takes as many bytes as it has room for and refuses the rest.
type fullDisk struct{ room int }

func (d *fullDisk) Write(p []byte) (int, error) {
	if len(p) > d.room {
		return 0, errDiskFull
	}
	d.room -= len(p)

	return len(p), nil
}

// Wherever the writing stops, the caller hears of it rather than getting a
// file with sets missing.
func TestHistoryExport_WriteArchiveReportsAFailedWrite(t *testing.T) {
	t.Parallel()

	// Random IDs do not compress, so the archive outgrows every buffer.
	sets := make([]*training.LoggedSet, 0, 2000)
	for range cap(sets) {
		sets = append(sets, &training.LoggedSet{WorkoutID: uuid.Must(uuid.NewV4())})
	}
	export := training.NewHistoryExport(sets, weightunit.Kilograms, distanceunit.Kilometers)

	var archive bytes.Buffer
	require.NoError(t, export.WriteArchive(&archive))

	for room := 0; room < archive.Len(); room += 1024 {
		require.ErrorIs(t, export.WriteArchive(&fullDisk{room: room}), errDiskFull, "room for %d bytes", room)
	}
}

func archiveFiles(t *testing.T, export *training.HistoryExport) map[string][]byte {
	t.Helper()

	var archive bytes.Buffer
	require.NoError(t, export.WriteArchive(&archive))

	reader, err := zip.NewReader(bytes.NewReader(archive.Bytes()), int64(archive.Len()))
	require.NoError(t, err)

	files := make(map[string][]byte, len(reader.File))
	for _, file := range reader.File {
		content, err := file.Open()
		require.NoError(t, err)
		files[file.Name], err = io.ReadAll(content)
		require.NoError(t, err)
		require.NoError(t, content.Close())
	}

	return files
}

func csvRows(t *testing.T, content []byte) [][]string {
	t.Helper()

	// Excel reads a CSV as UTF-8 only when it opens with a byte order mark.
	content, marked := bytes.CutPrefix(content, []byte("\ufeff"))
	require.True(t, marked, "byte order mark")

	rows, err := csv.NewReader(bytes.NewReader(content)).ReadAll()
	require.NoError(t, err)

	return rows
}
