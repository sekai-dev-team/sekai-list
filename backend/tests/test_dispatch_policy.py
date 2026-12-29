from unittest import TestCase

from app.dispatch import Proposal, Snapshot, decide


def make_snapshot(**overrides: object) -> Snapshot:
    values: dict[str, object] = {
        "workspace": "workspace-1",
        "team": "team-1",
        "issue": "issue-1",
        "revision": "revision-1",
        "assignee": None,
        "assignable": frozenset({"agent-1", "agent-2"}),
        "closed": False,
    }
    values.update(overrides)
    return Snapshot(**values)  # type: ignore[arg-type]


def make_proposal(**overrides: object) -> Proposal:
    values: dict[str, object] = {
        "workspace": "workspace-1",
        "team": "team-1",
        "issue": "issue-1",
        "revision": "revision-1",
        "candidate": "agent-1",
    }
    values.update(overrides)
    return Proposal(**values)  # type: ignore[arg-type]


class DispatchPolicyTest(TestCase):
    def test_assigns_candidate_when_scope_and_revision_match(self) -> None:
        self.assertEqual(decide(make_snapshot(), make_proposal()), "assign")

    def test_reports_wrong_scope(self) -> None:
        for field in ("workspace", "team", "issue"):
            with self.subTest(field=field):
                self.assertEqual(
                    decide(
                        make_snapshot(),
                        make_proposal(**{field: "other"}),
                    ),
                    "wrong_scope",
                )

    def test_reports_closed_before_other_checks(self) -> None:
        snapshot = make_snapshot(closed=True, assignee="human-1")
        self.assertEqual(decide(snapshot, make_proposal(revision="old")), "closed")

    def test_reports_claimed_issue(self) -> None:
        snapshot = make_snapshot(assignee="human-1")
        self.assertEqual(
            decide(snapshot, make_proposal(candidate="not-assignable")),
            "claimed",
        )

    def test_reports_stale_or_missing_revision(self) -> None:
        self.assertEqual(
            decide(make_snapshot(), make_proposal(revision="revision-2")),
            "stale",
        )
        self.assertEqual(
            decide(make_snapshot(revision=""), make_proposal(revision="")),
            "stale",
        )

    def test_reports_ineligible_candidate(self) -> None:
        self.assertEqual(
            decide(make_snapshot(), make_proposal(candidate="human-9")),
            "ineligible",
        )
        self.assertEqual(
            decide(make_snapshot(), make_proposal(candidate="")),
            "ineligible",
        )
