package repo_test

import (
	"context"
	"time"

	"github.com/gofrs/uuid/v5"

	"github.com/crlssn/getstronger/server/repo"
	"github.com/crlssn/getstronger/server/testing/factory"
	"github.com/crlssn/getstronger/server/training"
)

// A thread reads oldest first whatever order its rows sit in on disk. The
// comments are inserted newest first, so heap order alone would return them
// backwards; the last two share a timestamp and fall back to their ids.
func (s *repoSuite) TestWorkoutCommentsLoadOldestFirst() {
	ctx := context.Background()

	workout := s.factory.NewWorkout()
	base := time.Date(2026, 12, 1, 12, 0, 0, 0, time.UTC)
	tiedLow := uuid.Must(uuid.FromString("00000000-0000-4000-8000-000000000001"))
	tiedHigh := uuid.Must(uuid.FromString("00000000-0000-4000-8000-000000000002"))
	s.factory.NewWorkoutComment(factory.WorkoutCommentWorkoutID(workout.ID), factory.WorkoutCommentText("third"),
		factory.WorkoutCommentCreatedAt(base.Add(2*time.Minute)))
	s.factory.NewWorkoutComment(factory.WorkoutCommentWorkoutID(workout.ID), factory.WorkoutCommentText("second"),
		factory.WorkoutCommentCreatedAt(base.Add(time.Minute)))
	s.factory.NewWorkoutComment(factory.WorkoutCommentWorkoutID(workout.ID), factory.WorkoutCommentText("first b"),
		factory.WorkoutCommentCreatedAt(base), factory.WorkoutCommentID(tiedHigh))
	s.factory.NewWorkoutComment(factory.WorkoutCommentWorkoutID(workout.ID), factory.WorkoutCommentText("first a"),
		factory.WorkoutCommentCreatedAt(base), factory.WorkoutCommentID(tiedLow))
	want := []string{"first a", "first b", "second", "third"}

	got, err := s.repo.GetWorkout(ctx, repo.GetWorkoutWithID(workout.ID), repo.GetWorkoutLoadComments())
	s.Require().NoError(err)
	s.Require().Equal(want, commentTexts(got.Comments))

	listed, err := s.repo.ListWorkouts(ctx, repo.ListWorkoutsWithIDs([]uuid.UUID{workout.ID}), repo.ListWorkoutsLoadComments())
	s.Require().NoError(err)
	s.Require().Len(listed, 1)
	s.Require().Equal(want, commentTexts(listed[0].Comments))
}

func commentTexts(comments []*training.WorkoutComment) []string {
	texts := make([]string, 0, len(comments))
	for _, comment := range comments {
		texts = append(texts, comment.Comment)
	}

	return texts
}
