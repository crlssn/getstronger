package training

import "time"

const (
	daysPerWeek         = 7
	mondayWeekdayOffset = 6
)

// Week is a training week, which starts on a Monday.
type Week struct {
	start time.Time
}

// WeekOf is the training week the given moment falls in.
func WeekOf(moment time.Time) Week {
	dayOffset := (int(moment.Weekday()) + mondayWeekdayOffset) % daysPerWeek
	start := moment.AddDate(0, 0, -dayOffset)

	return Week{start: time.Date(start.Year(), start.Month(), start.Day(), 0, 0, 0, 0, start.Location())}
}

// Start is the Monday the week begins on.
func (w Week) Start() time.Time {
	return w.start
}

// Summarise is the tonnage and ground the workouts finished within the week
// added up to, ignoring any workout that finished before the week began.
func (w Week) Summarise(workouts []*Workout) WeekSummary {
	var summary WeekSummary
	for _, workout := range workouts {
		if workout.FinishedAt.Before(w.start) {
			continue
		}

		summary.Volume += TotalVolume(workout.Sets)
		summary.Distance += TotalDistance(workout.Sets)
	}

	return summary
}

// WeekSummary is how much training a week held.
type WeekSummary struct {
	Volume   Volume
	Distance Distance
}
