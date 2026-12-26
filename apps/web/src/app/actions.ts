"use server";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { act, text } from "@/server/act";
import { actionUser, auth, requireFresh } from "@/server/auth";
import type { Tenant } from "@/server/db";
import { env } from "@/server/env";
import { AppError } from "@/server/errors";
import { sendMail } from "@/server/mail";
import * as content from "@/server/ops/content";
import * as dates from "@/server/ops/dates";
import * as google from "@/server/ops/google";
import * as imports from "@/server/ops/imports";
import * as recommendations from "@/server/ops/recommendations";
import * as reports from "@/server/ops/reports";
import * as reviews from "@/server/ops/reviews";
import * as visibility from "@/server/ops/visibility";
import * as workspace from "@/server/ops/workspace";
import type { FormState } from "@/ui/form";

// Every action takes the user from the session. The bound ids are only a selection: the database
// checks membership and role again for each one.
type S = FormState;
const fields = (data: FormData) => Object.fromEntries([...data.entries()].filter(([, v]) => typeof v === "string"));
const on = (user: Tenant["user"], org: string): Tenant => ({ user, org });

export async function createOrganization(_: S, data: FormData) {
  return act(async (user) => redirect(`/o/${await workspace.createOrganization(user, { name: text(data, "name") })}`));
}
export async function acceptInvitation(token: string, _: S, _data: FormData) {
  return act(async (user) => redirect(`/o/${await workspace.acceptInvitation(user, token)}`));
}
export async function createProject(org: string, _: S, data: FormData) {
  return act(async (user) =>
    redirect(
      `/o/${org}/p/${await workspace.createProject(on(user, org), { name: text(data, "name"), origin: text(data, "origin") })}/sources`,
    ),
  );
}
export async function invite(org: string, _: S, data: FormData) {
  return act(async (user) => {
    const sent = await workspace.invite(on(user, org), { email: text(data, "email"), role: text(data, "role") });
    await sendMail({
      to: sent.email,
      subject: `Join ${sent.organization}`,
      text: `You are invited to join ${sent.organization}. The link works once, for seven days:\n${new URL(`/invite/${sent.token}`, env().BETTER_AUTH_URL)}`,
    });
    return `Invitation sent to ${sent.email}.`;
  });
}
export async function revokeInvitation(org: string, id: string, _: S, _data: FormData) {
  return act(async (user) => {
    await workspace.revokeInvitation(on(user, org), id);
    return "Invitation cancelled.";
  });
}
export async function changeMember(org: string, member: string, _: S, data: FormData) {
  return act(async (user) => {
    const role = text(data, "role");
    if (role === "owner") requireFresh(user);
    await workspace.changeMember(on(user, org), {
      member,
      role: role === "removed" ? "viewer" : role,
      status: role === "removed" ? "removed" : "active",
    });
    return role === "removed" ? "Member removed." : "Role changed.";
  });
}
export async function deleteAccount(_: S, data: FormData) {
  return act(async (user) => {
    requireFresh(user);
    if (text(data, "email").trim().toLowerCase() !== user.email) throw new AppError("invalid", "Enter your own email address exactly.");
    await auth()
      .api.verifyPassword({ body: { password: text(data, "password") }, headers: await headers() })
      .catch(() => {
        throw new AppError("forbidden", "The password is not correct.");
      });
    await auth().api.deleteUser({ body: { password: text(data, "password") }, headers: await headers() });
    redirect("/sign-in");
  });
}

export async function uploadImport(org: string, project: string, _: S, data: FormData) {
  return act(async (user) => {
    const [periods, pages] = [data.get("periods"), data.get("pages")];
    if (!(periods instanceof File && periods.size && pages instanceof File && pages.size))
      throw new AppError("invalid", "Choose both files.");
    const result = await imports.uploadImport(on(user, org), project, await periods.text(), Buffer.from(await pages.arrayBuffer()));
    return result.job ? "Upload received. The rows are being checked." : "This exact file is already imported. Nothing changed.";
  });
}
export async function uploadDates(org: string, project: string, _: S, data: FormData) {
  return act(async (user) => {
    const file = data.get("dates");
    if (!(file instanceof File && file.size)) throw new AppError("invalid", "Choose a file.");
    const count = await dates.uploadDates(on(user, org), project, Buffer.from(await file.arrayBuffer()));
    return `End dates saved for ${count.toLocaleString("en-IN")} pages. They replace the earlier list.`;
  });
}
export async function withdrawImport(org: string, id: string, _: S, _data: FormData) {
  return act(async (user) => {
    await imports.withdrawImport(on(user, org), id);
    return "Import withdrawn.";
  });
}
export async function connectGoogle(org: string, project: string, provider: google.Provider, _: S, _data: FormData) {
  return act(async (user) => redirect(await google.startConnect(on(user, org), project, provider)));
}
export async function selectProperty(org: string, project: string, connection: string, _: S, data: FormData) {
  return act(async (user) => {
    await google.selectProperty(on(user, org), project, connection, text(data, "property"));
    return "Property saved.";
  });
}
export async function syncNow(org: string, project: string, connection: string, _: S, _data: FormData) {
  return act(async (user) => {
    await google.syncNow(on(user, org), project, connection);
    return "Sync started.";
  });
}
export async function disconnect(org: string, project: string, connection: string, _: S, _data: FormData) {
  return act(async (user) => {
    await google.disconnect(on(user, org), project, connection);
    return "Disconnected. Saved imports are kept.";
  });
}
export async function controlJob(org: string, id: string, wanted: "cancel" | "retry", _: S, _data: FormData) {
  return act(async (user) => {
    await workspace.controlJob(on(user, org), id, wanted);
    return wanted === "cancel" ? "Cancelled." : "Queued again.";
  });
}

export async function saveReview(org: string, project: string, _: S, data: FormData) {
  return act(async (user) => `Saved as version ${(await reviews.saveReview(on(user, org), project, fields(data))).version}.`);
}
export async function recordPublication(org: string, project: string, _: S, data: FormData) {
  return act(async (user) => {
    await reviews.recordPublication(on(user, org), project, fields(data));
    return "Publication recorded.";
  });
}
export async function recordOutcome(org: string, project: string, _: S, data: FormData) {
  return act(async (user) => {
    await reviews.recordOutcome(on(user, org), project, fields(data));
    return "Outcome recorded.";
  });
}
export async function refreshRecommendations(org: string, project: string, importId: string, _: S, _data: FormData) {
  return act(async (user) => {
    const added = await recommendations.refreshRecommendations(on(user, org), project, importId);
    return added ? `${added} suggestions added.` : "Nothing new to suggest.";
  });
}
export async function decideRecommendation(org: string, project: string, _: S, data: FormData) {
  return act(async (user) => {
    await recommendations.decideRecommendation(on(user, org), project, fields(data));
    return "Decision saved.";
  });
}
export async function requestWording(org: string, project: string, id: string, _: S, _data: FormData) {
  return act(async (user) => {
    await recommendations.requestWording(on(user, org), project, id);
    return "Requested.";
  });
}

export async function addSnapshot(org: string, project: string, _: S, data: FormData) {
  return act(async (user) => {
    const file = data.get("file");
    const body = file instanceof File && file.size ? await file.text() : text(data, "body");
    await content.addSnapshot(on(user, org), project, { ...fields(data), body });
    return "Snapshot saved. It is being read.";
  });
}
export async function addQuestion(org: string, project: string, _: S, data: FormData) {
  return act(async (user) => {
    await content.addQuestion(on(user, org), project, fields(data));
    return "Question added.";
  });
}
export async function removeQuestion(org: string, project: string, id: string, _: S, _data: FormData) {
  return act(async (user) => {
    await content.removeQuestion(on(user, org), project, id);
    return "Question removed.";
  });
}
export async function answerQuestion(org: string, project: string, _: S, data: FormData) {
  return act(async (user) => {
    await content.answerQuestion(on(user, org), project, fields(data));
    return "Answer saved.";
  });
}

export async function addBrand(org: string, project: string, _: S, data: FormData) {
  return act(async (user) => {
    await visibility.addBrand(on(user, org), project, { ...fields(data), isOwn: text(data, "owner") === "own" });
    return "Brand added.";
  });
}
export async function addPrompt(org: string, project: string, _: S, data: FormData) {
  return act(async (user) => {
    await visibility.addPrompt(on(user, org), project, fields(data));
    return "Prompt added.";
  });
}
export async function retire(org: string, project: string, table: "brands" | "prompts", id: string, _: S, _data: FormData) {
  return act(async (user) => {
    await visibility.retire(on(user, org), project, table === "brands" ? "brands" : "prompts", id);
    return "Removed from new runs.";
  });
}
export async function scheduleRun(org: string, project: string, _: S, data: FormData) {
  return act(async (user) => {
    const { id } = await visibility.scheduleRun(on(user, org), project, {
      ...fields(data),
      prompts: data.getAll("prompts"),
      brands: data.getAll("brands"),
      modes: data.getAll("modes"),
    });
    redirect(`/o/${org}/p/${project}/visibility/${id}`);
  });
}

export async function createReport(org: string, project: string, _: S, data: FormData) {
  return act(async (user) =>
    redirect(`/o/${org}/p/${project}/reports/${await reports.createReport(on(user, org), project, fields(data))}`),
  );
}
export async function removeReport(org: string, project: string, id: string, _: S, _data: FormData) {
  return act(async (user) => {
    await reports.removeReport(on(user, org), project, id);
    redirect(`/o/${org}/p/${project}/reports`);
  });
}
export async function setArchived(org: string, project: string, archived: boolean, _: S, _data: FormData) {
  return act(async (user) => {
    await workspace.setArchived(on(user, org), project, archived === true);
    return archived ? "Project archived. No new work will start." : "Project restored.";
  });
}
export async function renameProject(org: string, project: string, _: S, data: FormData) {
  return act(async (user) => {
    await workspace.renameProject(on(user, org), project, text(data, "name"));
    return "Name saved.";
  });
}
export async function deleteOrganization(org: string, _: S, data: FormData) {
  return act(async (user) => {
    requireFresh(await actionUser());
    await workspace.deleteOrganization(on(user, org), text(data, "name"));
    redirect("/");
  });
}
export async function deleteProject(org: string, project: string, _: S, data: FormData) {
  return act(async (user) => {
    requireFresh(await actionUser());
    await workspace.deleteProject(on(user, org), project, text(data, "name"));
    redirect(`/o/${org}`);
  });
}
