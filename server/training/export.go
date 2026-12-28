package training

import (
	"archive/zip"
	"encoding/csv"
	"encoding/json"
	"fmt"
	"io"
	"strconv"
	"time"

	"github.com/gofrs/uuid/v5"

	"github.com/crlssn/getstronger/server/distanceunit"
	"github.com/crlssn/getstronger/server/weightunit"
)

const (
	historyCSVName  = "training-history.csv"
	historyJSONName = "training-history.json"

	// Excel reads a CSV as UTF-8 only when it opens with one.
	byteOrderMark = "\ufeff"
)

// LoggedSet is a set together with the session and exercise it was logged in,
// with its weight in kilograms and its distance in kilometres.
type LoggedSet struct {
	WorkoutID         uuid.UUID
	WorkoutName       string
	WorkoutStartedAt  time.Time
	WorkoutFinishedAt time.Time
	ExerciseName      string
	// SetNumber counts from one within the exercise in its workout.
	SetNumber       int
	Reps            int32
	Weight          float64
	Distance        float64
	DurationSeconds int32
}

// HistoryExport is an athlete's logged sets as a file they can keep, read in
// the units they train in.
type HistoryExport struct {
	rows []historyRow
}

// historyRow is one exported set. Its JSON names are the CSV's column names.
type historyRow struct {
	WorkoutID       uuid.UUID         `json:"workoutId"`
	Workout         string            `json:"workout"`
	StartedAt       time.Time         `json:"startedAt"`
	FinishedAt      time.Time         `json:"finishedAt"`
	Exercise        string            `json:"exercise"`
	Set             int               `json:"set"`
	Reps            int32             `json:"reps"`
	Weight          float64           `json:"weight"`
	WeightUnit      weightunit.Unit   `json:"weightUnit"`
	Distance        float64           `json:"distance"`
	DistanceUnit    distanceunit.Unit `json:"distanceUnit"`
	DurationSeconds int32             `json:"durationSeconds"`
}

func NewHistoryExport(sets []*LoggedSet, weightUnit weightunit.Unit, distanceUnit distanceunit.Unit) *HistoryExport {
	rows := make([]historyRow, 0, len(sets))
	for _, set := range sets {
		rows = append(rows, historyRow{
			WorkoutID:       set.WorkoutID,
			Workout:         set.WorkoutName,
			StartedAt:       set.WorkoutStartedAt.UTC(),
			FinishedAt:      set.WorkoutFinishedAt.UTC(),
			Exercise:        set.ExerciseName,
			Set:             set.SetNumber,
			Reps:            set.Reps,
			Weight:          weightunit.FromKilograms(set.Weight, string(weightUnit)),
			WeightUnit:      weightUnit,
			Distance:        distanceunit.FromKilometers(set.Distance, string(distanceUnit)),
			DistanceUnit:    distanceUnit,
			DurationSeconds: set.DurationSeconds,
		})
	}

	return &HistoryExport{rows: rows}
}

// WriteArchive writes a zip of the history as CSV, for a spreadsheet, and as
// JSON, for another app. A history with no sets is written as empty files.
func (e *HistoryExport) WriteArchive(w io.Writer) error {
	archive := zip.NewWriter(w)

	for _, file := range []struct {
		name  string
		write func(io.Writer) error
	}{
		{historyCSVName, e.writeCSV},
		{historyJSONName, e.writeJSON},
	} {
		entry, err := archive.Create(file.name)
		if err != nil {
			return fmt.Errorf("history archive entry: %w", err)
		}
		if err = file.write(entry); err != nil {
			return err
		}
	}

	if err := archive.Close(); err != nil {
		return fmt.Errorf("history archive close: %w", err)
	}

	return nil
}

func (e *HistoryExport) writeCSV(w io.Writer) error {
	if _, err := io.WriteString(w, byteOrderMark); err != nil {
		return fmt.Errorf("history csv byte order mark: %w", err)
	}

	records := make([][]string, 0, len(e.rows)+1)
	records = append(records, []string{
		"workoutId", "workout", "startedAt", "finishedAt", "exercise", "set", "reps",
		"weight", "weightUnit", "distance", "distanceUnit", "durationSeconds",
	})
	for _, row := range e.rows {
		records = append(records, []string{
			row.WorkoutID.String(),
			row.Workout,
			row.StartedAt.Format(time.RFC3339),
			row.FinishedAt.Format(time.RFC3339),
			row.Exercise,
			strconv.Itoa(row.Set),
			strconv.Itoa(int(row.Reps)),
			formatMeasure(row.Weight),
			string(row.WeightUnit),
			formatMeasure(row.Distance),
			string(row.DistanceUnit),
			strconv.Itoa(int(row.DurationSeconds)),
		})
	}

	if err := csv.NewWriter(w).WriteAll(records); err != nil {
		return fmt.Errorf("history csv write: %w", err)
	}

	return nil
}

func (e *HistoryExport) writeJSON(w io.Writer) error {
	document := struct {
		Sets []historyRow `json:"sets"`
	}{e.rows}
	if err := json.NewEncoder(w).Encode(document); err != nil {
		return fmt.Errorf("history json write: %w", err)
	}

	return nil
}

// formatMeasure prints a number the way it was logged: 5 rather than 5.000000.
func formatMeasure(value float64) string {
	return strconv.FormatFloat(value, 'f', -1, 64)
}
