// `ownTodos:*`: the person's own todos (shared ones travel with People), kept the same on the
// laptop and on This phone. One item is a todo with everything under it. The app compares both
// sides with what they last agreed on (apps/mobile/src/lib/own-todos-sync.ts).

export type OwnTodoPoint = {
  id: string;
  parentId: string | null;
  title: string;
  notes: string | null;
  priority: number;
  status: string;
  due: string | null;
  remindAt: number | null;
  createdAt: number;
  updatedAt: number;
  doneAt: number | null;
  tags: string[];
};

export type OwnTodoComment = {
  id: string;
  pointId: string;
  author: string;
  text: string;
  at: number;
  editedAt: number | null;
};

export type OwnTodo = {
  /** The top todo's id. */
  id: string;
  list: { id: string; name: string; project: string | null };
  /** The top one first, then every sub-task after its parent. */
  points: OwnTodoPoint[];
  comments: OwnTodoComment[];
};

export type OwnTodoList = {
  items: { id: string; sha256: string; project: string | null }[];
  /** There, but not travelling this way: shared, in an archived list, or too large. */
  kept: string[];
  /** The projects this side has a list for. */
  projects: string[];
};

/** "changed": not what was expected any more. "refused": this side does not take it. */
export type OwnTodoWriteResult = {
  id: string;
  result: "written" | "changed" | "refused";
  /** What this side holds now; null for nothing. */
  sha256: string | null;
};

/** On This phone: what no laptop has yet. */
export type OwnTodosWaiting = {
  count: number;
  titles: string[];
  /** When a laptop and this phone last agreed; null for never. */
  syncedAt: number | null;
};
