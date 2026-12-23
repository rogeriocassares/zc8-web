// D147: what a planning tool must do for zc8 to keep its tasks registered there. One implementation per tool
// (src/pm/openproject.ts); src/pm/engine.ts only speaks this. Status is zc8's three (todo / doing / done), mapped per
// connection; planning fields are read, never written.
import type { TaskStatus } from "../db/pm/schema";

export type RemoteProject = { externalId: string; key: string; name: string; parentExternalId: string | null };
export type RemoteTask = {
  externalId: string;
  projectExternalId: string | null;
  subject: string;
  // the tool's description without zc8's block (links, the zc8 link)
  description: string;
  status: TaskStatus;
  version: number; // OpenProject lockVersion: grows on every change
  updatedAt: Date;
  createdAt: Date;
  planning: { assignee: string | null; priority: string | null; type: string | null; startDate: string | null; dueDate: string | null };
};
export type PushTask = { subject: string; description: string; status: TaskStatus; projectExternalId: string };

export class StaleVersion extends Error {}
export class RemoteGone extends Error {}

export interface PmProvider {
  whoAmI(): Promise<{ name: string; login: string }>;
  // the tool's statuses for zc8's three (found by name, editable later)
  defaultStatusMap(): Promise<Record<TaskStatus, { id: string; name: string }>>;
  projects(): Promise<RemoteProject[]>;
  createProject(p: { name: string; key: string; description: string | null; parentExternalId: string | null }): Promise<RemoteProject>;
  createTask(t: PushTask): Promise<RemoteTask>;
  // throws StaleVersion when the tool changed it since `version`, RemoteGone when it was deleted there
  updateTask(externalId: string, version: number, t: PushTask): Promise<RemoteTask>;
  deleteTask(externalId: string): Promise<void>;
  task(externalId: string): Promise<RemoteTask | null>;
  // every task changed since `since` (all when null), oldest first
  changedSince(since: string | null): Promise<RemoteTask[]>;
  // the ids of every task in these projects (deletions: a ref whose id is gone was deleted in the tool)
  taskIds(projectExternalIds: string[]): Promise<Set<string>>;
  url(externalId: string): string;
}
