/** Seed data for the mocked Tasks backend: two spaces, a status flow with comment-asking moves, custom fields, views (one of them Gantt) and a stress task. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type MockTask = Record<string, any>;

const ROW = { space_id: 1, start_date: null as string | null, is_milestone: false, is_gantt_task: false, completion_percent: 0 };
const t = (o: MockTask): MockTask => {
  const row: MockTask = { ...ROW, tags: [], comments: [], custom_fields: {}, assignees: [], assignee: null, ...o };
  if (!row.assignees.length && row.assignee) row.assignees = [row.assignee];
  row.assignee = row.assignees[0] ?? null;
  return row;
};
const C = { project_id: 1, project_code: "C7801", project_color: "#6CB6EA" };
const R = { project_id: 2, project_code: "R5301", project_color: "#B7A3F2" };
const NONE = { project_id: null, project_code: null, project_color: null };
const WEEKLY = "C7801/Meetings/Weekly sync.md";

export function seedTasks(): MockTask[] {
  return [
    t({ id: 12, title: "Order the steel", description: "Order **plates** from the supplier.\n\nSpec on `Y:\\Specs\\steel.pdf`.", status: "in_progress", priority: "high", assignee: "AM", deadline: "2026-12-01", start_date: "2026-11-20", ...C, note_path: "C7801/Design/Rudder stock scantlings.md" }),
    t({ id: 13, title: "Confirm rudder bearing size", description: "", status: "todo", priority: "normal", assignee: null, deadline: "2030-03-02", ...C, note_path: "C7801/Design/Rudder stock scantlings.md" }),
    t({
      id: 14,
      title: "Book the class survey for the hull inspection",
      description: "Surveyor wants the **stability booklet** first.\n\nShare: \\\\\\\\fileserver\\\\share\\\\c7801\\\\survey.xlsx and Y:\\Surveys\\2026",
      status: "todo",
      priority: "urgent",
      assignees: ["Jose Rodrigues", "AM"],
      deadline: "2026-03-20",
      start_date: "2026-03-01",
      ...C,
      tags: ["c7801", "survey", "hull"],
      custom_fields: { class: "Cat A", hours: 6 },
      note_path: WEEKLY,
      comments: [
        { id: "c1", author: "AM", text: "Surveyor is free from the 20th. See `Y:\\Surveys\\2026\\booking.msg`", created_at: "2026-12-20T09:14:00", updated_at: null },
        { id: "c2", author: "Jose Rodrigues", text: "Thanks, **booking** it.", created_at: "2026-12-21T16:40:00", updated_at: null },
      ],
    }),
    t({
      id: 15,
      title: "Review structural calculations for the keel plate thickness against classification society rules revision 2026 appendix C and the yard margin policy",
      description: "A long one.",
      status: "blocked",
      priority: "high",
      assignees: ["Jose Rodrigues", "AM", "Ines Duarte", "Tom Baker", "Priya Nair"],
      deadline: "2026-12-10",
      is_milestone: true,
      ...C,
      tags: ["c7801", "structure", "keel", "class-rules", "review"],
      custom_fields: { class: "Cat B", hours: 12.5, approved: true, reviewer: "Ines Duarte" },
      note_path: WEEKLY,
    }),
    t({ id: 16, title: "Check bilge pump capacity", status: "in_review", priority: "normal", assignee: "Ines Duarte", deadline: "2030-01-10", ...R, custom_fields: { class: "Cat C" } }),
    t({ id: 17, title: "Update GA drawing rev C", status: "in_review", priority: "high", assignee: "Tom Baker", deadline: "2030-02-01", ...C, tags: ["drawing"] }),
    t({ id: 18, title: "Issue purchase order for plates", status: "done", priority: "normal", assignee: "AM", deadline: "2026-11-10", ...C }),
    t({ id: 19, title: "Evaluate an alternative alloy", status: "backlog", priority: "low", deadline: null, ...NONE }),
    t({ id: 20, title: "Draft the sea trial schedule", status: "todo", priority: "normal", assignee: "Jose Rodrigues", deadline: "2030-01-15", ...C, tags: ["trials"] }),
    t({ id: 21, title: "Old supplier audit", status: "archived", priority: "low", deadline: null, ...C }),
    t({ id: 22, title: "Hydrostatics report", status: "in_progress", priority: "normal", assignee: "Wen Li", deadline: "2030-04-01", ...R }),
    t({ id: 23, title: "Chase class approval of the fire plan", status: "blocked", priority: "normal", assignee: "AM", deadline: "2030-05-01", ...C }),
    t({ id: 31, space_id: 2, title: "Swap the garage lights", status: "todo", priority: "normal", assignee: "Jose Rodrigues", deadline: null, ...NONE, custom_fields: { room: "Garage", cost: 40 } }),
    t({ id: 32, space_id: 2, title: "Label the lab shelves", status: "in_progress", priority: "low", deadline: null, ...NONE, custom_fields: { room: "Lab" } }),
    t({ id: 33, space_id: 2, title: "Order a bench power supply", status: "done", priority: "normal", deadline: null, ...NONE }),
  ];
}

/** Space 1's flow: todo → blocked and in_progress → in_review ask for a comment; nothing reaches archived or leaves done but back to in_progress. */
export const FLOW = {
  todo: { backlog: false, in_progress: false, blocked: true },
  in_progress: { todo: false, blocked: true, in_review: true, done: false },
  in_review: { in_progress: true, done: false },
  blocked: { todo: false, in_progress: false },
  done: { in_progress: false },
  backlog: { todo: false },
};

export const FIELDS_1 = [
  { id: "class", name: "Class", type: "dropdown", options: ["Cat A", "Cat B", "Cat C"], colors: { "Cat A": "#56C8A8", "Cat B": "#F59E4B", "Cat C": "#EF6461" }, show_inline: true },
  { id: "hours", name: "Hours", type: "number", options: [], colors: {}, show_inline: true },
  { id: "approved", name: "Approved", type: "checkbox", options: [], colors: {}, show_inline: false },
  { id: "reviewer", name: "Reviewer", type: "person", options: [], colors: {}, show_inline: false },
  { id: "drawing", name: "Drawing no.", type: "text", options: [], colors: {}, show_inline: false },
  { id: "checked", name: "Checked on", type: "date", options: [], colors: {}, show_inline: false },
];
export const FIELDS_2 = [
  { id: "room", name: "Room", type: "dropdown", options: ["Lab", "Garage"], colors: { Lab: "#6CB6EA", Garage: "#B7A3F2" }, show_inline: true },
  { id: "cost", name: "Cost", type: "number", options: [], colors: {}, show_inline: true },
];

const FILTERS = { project_id: null, assignee: null, tag: null, custom_fields: {}, has_deadline: null, has_start_date: null, due_after: null, due_before: null, priority: null, status: null, is_gantt_task: null, is_milestone: null, has_note: null, start_after: null, start_before: null, gantt_color_by: null };

export const seedViews = () => [
  { id: 1, space_id: 1, name: "Open C7801", view_type: "list", filters: { ...FILTERS, project_id: [1], is_gantt_task: false, gantt_color_by: "class" } },
  { id: 2, space_id: 1, name: "Backlog triage", view_type: "backlog", filters: { ...FILTERS, status: ["backlog", "todo"] } },
  { id: 3, space_id: 1, name: "Shop floor Gantt", view_type: "gantt", filters: { ...FILTERS, is_gantt_task: true, gantt_color_by: "class" } },
  { id: 4, space_id: 1, name: "C7801 board", view_type: "kanban", filters: { ...FILTERS, project_id: [1] } },
  { id: 5, space_id: 1, name: "Everything board", view_type: "kanban", filters: { ...FILTERS } },
];

export const PEOPLE = [
  { id: 1, space_id: 1, name: "Jose Rodrigues", email: null, company: null, is_external: false, avatar_url: null, is_me: true, color: "#F2B544" },
  { id: 2, space_id: 1, name: "AM", email: null, company: "Yard", is_external: false, avatar_url: null, is_me: false, color: "#6CB6EA" },
  { id: 3, space_id: 1, name: "Ines Duarte", email: null, company: null, is_external: false, avatar_url: null, is_me: false, color: "#B7A3F2" },
  { id: 4, space_id: 1, name: "Tom Baker", email: null, company: "Class society", is_external: true, avatar_url: null, is_me: false, color: "#56C8A8" },
  { id: 5, space_id: 1, name: "Priya Nair", email: null, company: null, is_external: false, avatar_url: null, is_me: false, color: "#F28BC0" },
  { id: 6, space_id: 1, name: "Wen Li", email: null, company: null, is_external: false, avatar_url: null, is_me: false, color: "#F59E4B" },
  { id: 7, space_id: 2, name: "Jose Rodrigues", email: null, company: null, is_external: false, avatar_url: null, is_me: true, color: "#F2B544" },
];
