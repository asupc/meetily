//! Pure helpers for mapping diarization output onto transcript segments.
//!
//! Kept free of model/runtime dependencies so it can be unit-tested without
//! loading ONNX models.

/// One diarized speech span, in seconds from the start of the recording.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct SpeakerSpan {
    pub start: f64,
    pub end: f64,
    pub speaker_id: u32,
}

/// One transcript segment's time range, in seconds from the start of the recording.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct SegmentRange {
    pub start: f64,
    pub end: f64,
}

/// Minimum absolute overlap (seconds) required to trust an assignment.
const MIN_OVERLAP_SECONDS: f64 = 0.5;
/// Minimum fraction of the transcript segment that must be covered.
const MIN_OVERLAP_FRACTION: f64 = 0.3;

fn overlap_seconds(a: SegmentRange, b: SpeakerSpan) -> f64 {
    (a.end.min(b.end) - a.start.max(b.start)).max(0.0)
}

/// Picks the speaker whose span overlaps the transcript segment the most.
///
/// Returns `None` when the best overlap is below both the absolute floor and
/// the relative fraction, so ambiguous short segments stay unlabeled instead of
/// being mislabeled.
pub fn assign_speaker(segment: SegmentRange, spans: &[SpeakerSpan]) -> Option<u32> {
    if spans.is_empty() || segment.end <= segment.start {
        return None;
    }

    let duration = segment.end - segment.start;
    let required = MIN_OVERLAP_SECONDS.max(duration * MIN_OVERLAP_FRACTION);

    spans
        .iter()
        .map(|span| (span.speaker_id, overlap_seconds(segment, *span)))
        .filter(|(_, overlap)| *overlap >= required)
        .max_by(|(left_id, left_overlap), (right_id, right_overlap)| {
            left_overlap
                .partial_cmp(right_overlap)
                // Ties break toward the smaller speaker id for determinism.
                .unwrap_or(std::cmp::Ordering::Equal)
                .then_with(|| right_id.cmp(left_id))
        })
        .map(|(speaker_id, _)| speaker_id)
}

/// Assigns every segment in one pass, returning `None` for unlabeled segments.
pub fn assign_speakers(segments: &[SegmentRange], spans: &[SpeakerSpan]) -> Vec<Option<u32>> {
    segments
        .iter()
        .map(|segment| assign_speaker(*segment, spans))
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn span(start: f64, end: f64, speaker_id: u32) -> SpeakerSpan {
        SpeakerSpan { start, end, speaker_id }
    }

    fn range(start: f64, end: f64) -> SegmentRange {
        SegmentRange { start, end }
    }

    #[test]
    fn fully_contained_segment_takes_containing_speaker() {
        let spans = [span(0.0, 10.0, 1), span(10.0, 20.0, 2)];
        assert_eq!(assign_speaker(range(3.0, 6.0), &spans), Some(1));
        assert_eq!(assign_speaker(range(13.0, 16.0), &spans), Some(2));
    }

    #[test]
    fn partial_overlap_picks_largest_overlap() {
        let spans = [span(0.0, 5.0, 1), span(4.0, 12.0, 2)];
        // 4.0-8.0 overlaps speaker 1 by 1s and speaker 2 by 4s.
        assert_eq!(assign_speaker(range(4.0, 8.0), &spans), Some(2));
    }

    #[test]
    fn no_overlap_returns_none() {
        let spans = [span(0.0, 5.0, 1)];
        assert_eq!(assign_speaker(range(6.0, 9.0), &spans), None);
    }

    #[test]
    fn short_segment_with_tiny_overlap_is_not_labeled() {
        // 0.2s overlap is below the 0.5s floor and the 30% fraction of 2s.
        let spans = [span(0.0, 1.0, 1)];
        assert_eq!(assign_speaker(range(0.8, 2.8), &spans), None);
    }

    #[test]
    fn long_segment_accepts_thirty_percent_coverage() {
        // 10s segment, 4s overlap (40%) clears both the 0.5s floor and 30%.
        let spans = [span(0.0, 4.0, 3)];
        assert_eq!(assign_speaker(range(0.0, 10.0), &spans), Some(3));
    }

    #[test]
    fn degenerate_ranges_and_empty_spans_return_none() {
        assert_eq!(assign_speaker(range(5.0, 5.0), &[span(0.0, 10.0, 1)]), None);
        assert_eq!(assign_speaker(range(0.0, 5.0), &[]), None);
    }

    #[test]
    fn batch_assignment_preserves_order_and_gaps() {
        let spans = [span(0.0, 5.0, 1), span(10.0, 15.0, 2)];
        let result = assign_speakers(
            &[range(1.0, 3.0), range(6.0, 9.0), range(11.0, 14.0)],
            &spans,
        );
        assert_eq!(result, vec![Some(1), None, Some(2)]);
    }
}
