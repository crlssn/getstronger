package repo_test

import (
	"context"

	"github.com/gofrs/uuid/v5"

	"github.com/crlssn/getstronger/server/testing/factory"
)

// The count is everybody's reps; the flag is only ever the reader's own.
func (s *repoSuite) TestListWorkoutLikes() {
	ctx := context.Background()

	owner := s.factory.NewUser()
	viewer := s.factory.NewUser()
	repped := s.factory.NewWorkout(factory.WorkoutUserID(owner.ID))
	unrepped := s.factory.NewWorkout(factory.WorkoutUserID(owner.ID))
	s.factory.NewWorkoutLike(factory.WorkoutLikeWorkoutID(repped.ID), factory.WorkoutLikeUserID(owner.ID))
	s.factory.NewWorkoutLike(factory.WorkoutLikeWorkoutID(repped.ID), factory.WorkoutLikeUserID(viewer.ID))

	likes, err := s.repo.ListWorkoutLikes(ctx, viewer.ID, repped.ID, unrepped.ID)
	s.Require().NoError(err)
	s.Require().Equal(2, likes[repped.ID].Count)
	s.Require().True(likes[repped.ID].ByViewer)

	// A workout nobody has repped is absent from the map, which reads as none.
	s.Require().Zero(likes[unrepped.ID].Count)
	s.Require().False(likes[unrepped.ID].ByViewer)

	stranger := s.factory.NewUser()
	likes, err = s.repo.ListWorkoutLikes(ctx, stranger.ID, repped.ID)
	s.Require().NoError(err)
	s.Require().Equal(2, likes[repped.ID].Count)
	s.Require().False(likes[repped.ID].ByViewer)
}

// No workouts to ask about, which one empty page of the feed is.
func (s *repoSuite) TestListWorkoutLikesWithoutWorkouts() {
	likes, err := s.repo.ListWorkoutLikes(context.Background(), uuid.Must(uuid.NewV4()))
	s.Require().NoError(err)
	s.Require().Empty(likes)
}

// A page's reps are counted in the database and cost one statement, however
// often the page has been repped. Loading the rows to measure them cost one
// statement too, but carried every row across the wire to do it.
func (s *repoSuite) TestListWorkoutLikesCostsOneStatement() {
	ctx := context.Background()
	r, statements := s.countingRepo()

	viewer := s.factory.NewUser()
	workouts := s.factory.NewWorkoutSlice(3)
	ids := make([]uuid.UUID, 0, len(workouts))
	for _, workout := range workouts {
		ids = append(ids, workout.ID)
		s.factory.NewWorkoutLikeSlice(4, factory.WorkoutLikeWorkoutID(workout.ID))
	}

	statements.Store(0)
	likes, err := r.ListWorkoutLikes(ctx, viewer.ID, ids...)
	s.Require().NoError(err)
	s.Require().EqualValues(1, statements.Load())

	s.Require().Len(likes, len(ids))
	for _, id := range ids {
		s.Require().Equal(4, likes[id].Count)
		s.Require().False(likes[id].ByViewer)
	}
}
