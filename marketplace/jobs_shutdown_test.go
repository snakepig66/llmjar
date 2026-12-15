package marketplace

import (
	"context"
	"sync/atomic"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// TestJobGroupShutdownWaitsForInFlightRun is the graceful-shutdown acceptance
// test: a slow job is mid-run when StopJobs is called, and shutdown must block
// until that run finishes instead of tearing down underneath it. The group is
// registered into the same global list StartJobs uses so the test exercises
// the real StopJobs entry point.
func TestJobGroupShutdownWaitsForInFlightRun(t *testing.T) {
	group := newJobGroup()
	runStarted := make(chan struct{})
	releaseRun := make(chan struct{})
	var runs atomic.Int32

	group.start("slow", time.Millisecond, func() {
		runs.Add(1)
		close(runStarted)
		<-releaseRun
	})
	startedJobGroupsMu.Lock()
	startedJobGroups = append(startedJobGroups, group)
	startedJobGroupsMu.Unlock()
	t.Cleanup(func() {
		startedJobGroupsMu.Lock()
		for i, g := range startedJobGroups {
			if g == group {
				startedJobGroups = append(startedJobGroups[:i], startedJobGroups[i+1:]...)
				break
			}
		}
		startedJobGroupsMu.Unlock()
	})

	// Wait for the first tick to enter the slow run.
	select {
	case <-runStarted:
	case <-time.After(2 * time.Second):
		t.Fatal("job never started its first run")
	}

	stopped := make(chan error, 1)
	go func() {
		stopped <- StopJobs(context.Background())
	}()

	// While the in-flight run is blocked, shutdown must not return.
	select {
	case err := <-stopped:
		t.Fatalf("shutdown returned %v while a run was still in flight", err)
	case <-time.After(100 * time.Millisecond):
	}

	close(releaseRun)
	select {
	case err := <-stopped:
		require.NoError(t, err)
	case <-time.After(2 * time.Second):
		t.Fatal("shutdown did not return after the in-flight run finished")
	}

	// After stop was closed no further run may have started.
	assert.Equal(t, int32(1), runs.Load())
}

// TestJobGroupShutdownHonorsContextDeadline covers the escape hatch: when a
// run outlives the shutdown deadline, shutdown reports ctx.Err() instead of
// blocking forever; the goroutine still exits on its own afterwards.
func TestJobGroupShutdownHonorsContextDeadline(t *testing.T) {
	group := newJobGroup()
	runStarted := make(chan struct{})
	releaseRun := make(chan struct{})

	group.start("slower", time.Millisecond, func() {
		close(runStarted)
		<-releaseRun
	})

	select {
	case <-runStarted:
	case <-time.After(2 * time.Second):
		t.Fatal("job never started its first run")
	}

	ctx, cancel := context.WithTimeout(context.Background(), 50*time.Millisecond)
	defer cancel()
	err := group.shutdown(ctx)
	require.ErrorIs(t, err, context.DeadlineExceeded)

	// The surviving goroutine still exits once the run is released.
	close(releaseRun)
	done := make(chan struct{})
	go func() {
		group.wg.Wait()
		close(done)
	}()
	select {
	case <-done:
	case <-time.After(2 * time.Second):
		t.Fatal("job goroutine did not exit after the run was released")
	}
}

// TestJobGroupShutdownWithoutRuns covers the idle fast path: a group whose
// jobs never fired shuts down immediately.
func TestJobGroupShutdownWithoutRuns(t *testing.T) {
	group := newJobGroup()
	group.start("idle", time.Hour, func() {})

	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	require.NoError(t, group.shutdown(ctx))

	// Shutdown is idempotent: closing stop twice must not panic.
	require.NoError(t, group.shutdown(ctx))
}
