import { surveyQuestionFact } from "./question.ts";
import { openSliderChallenge } from "@platform/theme/challenge/client.ts";
import { cmsEventId, emitCmsEvent } from "@platform/theme/cms-client.ts";
import { answerIssue, type AnswerIssue, type SurveyQuestionView } from "./survey.ts";

type Question = SurveyQuestionView;

type SurveyPayload = {
  id: string;
  duplicatePolicy?: string;
  questions: Question[];
};

type SubmissionDraft = Pick<ReturnType<typeof readSubmission>, "answers" | "uploads">;

export function sameSurveyDraft(first: SubmissionDraft, second: SubmissionDraft) {
  return JSON.stringify(first.answers) === JSON.stringify(second.answers)
    && first.uploads.length === second.uploads.length
    && first.uploads.every((upload, index) => upload.key === second.uploads[index]?.key && upload.file === second.uploads[index]?.file);
}

export function surveyAttemptAfterSubmit(duplicatePolicy: string | undefined, replayed: boolean) {
  if (duplicatePolicy !== "unlimited") return "done" as const;
  return replayed ? "keep" as const : "clear" as const;
}

export function surveySuccessPresentation(successCopy: string | undefined, reference: string | undefined) {
  const copy = successCopy?.trim() ?? "";
  if (copy) return { text: copy, toast: true as const };
  const code = reference?.trim() ?? "";
  return { text: code, toast: false as const };
}

export type SurveyNoticeCopy = {
  required?: string;
  invalidEmail?: string;
  tooLong?: string;
  tooManyFiles?: string;
  failed?: string;
};

export function surveyProblemNotice(notices: SurveyNoticeCopy, issue: AnswerIssue | undefined, fallback: string) {
  const toast = Boolean(notices.failed?.trim() || notices.required?.trim());
  if (issue?.code === "email" && notices.invalidEmail?.trim()) return { text: notices.invalidEmail.trim(), toast: true as const };
  if (issue?.code === "length" && notices.tooLong?.trim()) return { text: notices.tooLong.trim(), toast: true as const };
  if (issue?.code === "files" && notices.tooManyFiles?.trim()) return { text: notices.tooManyFiles.trim(), toast: true as const };
  if (issue?.code === "required" && notices.required?.trim()) return { text: notices.required.trim(), toast: true as const };
  return { text: fallback, toast };
}

const submitEndpoint = "/_/public/survey/submit";

export function mountSurvey(root: HTMLElement) {
  if (root.dataset.cmsSurveyMounted === "1") return;
  const payload = readPayload(root.querySelector("[data-survey-payload]")?.textContent);
  const button = root.querySelector<HTMLButtonElement>("[data-survey-submit]");
  const message = root.querySelector<HTMLElement>("[data-survey-message]");
  if (!payload || !button || !message) return;
  const keepForm = root.dataset.surveyKeepForm === "true";
  root.dataset.cmsSurveyMounted = "1";
  mountBlanks(root);
  mountRanks(root);
  let clientToken = crypto.randomUUID();
  let ticket = "";
  let busy = false;
  let unconfirmedDraft: SubmissionDraft | null | undefined;
  const context = pageContext(root);
  const place = () => requestPlace(location.pathname || "/", root.dataset.locale || "");

  const submit = async (event: Event) => {
    event.preventDefault();
    if (busy) return;
    busy = true;
    button.disabled = true;
    let sentDraft: SubmissionDraft | undefined;
    try {
      const ready = readSubmission(root, payload.questions);
      if (ready.problem) {
        report(root, message, ready.problem, ready.issue);
        return;
      }
      hide(message);
      if (!ticket) ticket = await challenge(button, root, clientToken, message);
      if (!ticket) return;
      const current = readSubmission(root, payload.questions);
      if (current.problem) {
        report(root, message, current.problem, current.issue);
        return;
      }
      const eventId = cmsEventId();
      const submission = {
        surveyId: payload.id,
        clientToken,
        ticket,
        ...place(),
        ...context,
        answers: current.answers,
      };
      if (keepForm) sentDraft = current;
      const response = current.uploads.length
        ? await fetch(submitEndpoint, { method: "POST", credentials: "include", body: formData(submission, current.uploads) })
        : await fetch(submitEndpoint, {
            method: "POST",
            credentials: "include",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(submission),
          });
      const receipt = await readSurveyReceipt(response);
      if (!response.ok) {
        if (!receipt.rejected) unconfirmedDraft = rememberUnconfirmedDraft(unconfirmedDraft, sentDraft);
        ticket = "";
        report(root, message, receipt.message || root.dataset.surveyFailed?.trim() || "Could not send this survey.");
        return;
      }
      const body = receipt.data;
      if (!body) throw new Error("Could not confirm the survey submission.");
      sentDraft = undefined;
      if (body.replayed !== true) {
        emitCmsEvent("survey_submit", {
          surveyId: payload.id,
          ...(context.entryId ? { entryId: context.entryId } : {}),
        }, eventId);
      }
      const attempt = surveyAttemptAfterSubmit(payload.duplicatePolicy, body.replayed === true);
      const presented = surveySuccessPresentation(root.dataset.surveySuccess, body.reference);
      const acceptedDraft = body.replayed ? unconfirmedDraft : current;
      const clearAnswers = keepForm
        ? Boolean(acceptedDraft && sameSurveyDraft(acceptedDraft, readDraft(root, payload.questions)))
        : attempt !== "keep";
      announceSuccess(root, presented.toast ? presented.text : "");
      if (attempt === "done" && !keepForm) {
        root.replaceChildren(done(presented.text));
        return;
      }
      clientToken = crypto.randomUUID();
      ticket = "";
      unconfirmedDraft = undefined;
      if (presented.toast) hide(message);
      else if (presented.text) show(message, presented.text);
      else hide(message);
      if (clearAnswers) {
        resetAnswers(root, payload.questions);
        root.dispatchEvent(new CustomEvent("cms-survey-reset", { bubbles: true }));
      }
    } catch {
      unconfirmedDraft = rememberUnconfirmedDraft(unconfirmedDraft, sentDraft);
      ticket = "";
      report(root, message, root.dataset.surveyFailed?.trim() || "Could not send this survey.");
    } finally {
      busy = false;
      if (button.isConnected) button.disabled = false;
    }
  };
  if (root instanceof HTMLFormElement && button.type === "submit") root.addEventListener("submit", submit);
  else button.addEventListener("click", submit);
}

export function rememberUnconfirmedDraft(previous: SubmissionDraft | null | undefined, sent: SubmissionDraft | undefined) {
  if (!sent || previous === null) return previous;
  return !previous || sameSurveyDraft(previous, sent) ? sent : null;
}

function readSubmission(root: HTMLElement, questions: Question[]) {
  const { answers, uploads } = readDraft(root, questions);
  const issue = answerIssue(
    questions,
    answers,
    uploads.map((upload) => ({ key: upload.key, size: upload.file.size, type: upload.file.type, name: upload.file.name })),
  );
  return { answers, uploads, issue, problem: issue ? `Answer ${issue.label}` : undefined };
}

function readDraft(root: HTMLElement, questions: Question[]) {
  return { answers: collect(root, questions), uploads: collectFiles(root, questions) };
}

async function challenge(anchor: HTMLElement, root: HTMLElement, operationId: string, message: HTMLElement) {
  const result = await openSliderChallenge(root, { scene: "survey-submit", operationId, anchor });
  if (result.outcome === "unavailable") report(root, message, "Could not start the check.");
  return result.ticket;
}

export function requestPlace(pathname: string, locale: string) {
  const pagePath = pathname.trim().slice(0, 686) || "/";
  const code = locale.trim().slice(0, 35);
  return { pagePath, locale: code.length >= 2 ? code : "und" };
}

export function openFailure(result: { message?: unknown } | undefined) {
  return typeof result?.message === "string" && result.message.trim() ? result.message : undefined;
}

function pageContext(root: HTMLElement) {
  const entryId = root.dataset.entryId ?? "";
  const blockId = root.dataset.blockId ?? "";
  return {
    ...(/^[0-9a-f-]{36}$/i.test(entryId) ? { entryId } : {}),
    ...(blockId ? { blockId } : {}),
  };
}

function formData(submission: unknown, uploads: { key: string; file: File }[]) {
  const body = new FormData();
  body.append("payload", JSON.stringify(submission));
  for (const upload of uploads) body.append(`file:${upload.key}`, upload.file, upload.file.name);
  return body;
}

function mountRanks(root: HTMLElement) {
  for (const list of root.querySelectorAll<HTMLElement>("[data-rank]")) {
    const rows = () => [...list.querySelectorAll<HTMLElement>("[data-rank-value]")];
    const paint = () => {
      rows().forEach((row, index) => {
        const mark = row.querySelector("[data-rank-index]");
        if (mark) mark.textContent = String(index + 1);
      });
    };
    const destination = (item: HTMLElement, clientY: number) => {
      const listTop = list.getBoundingClientRect().top;
      const current = rows();
      const from = current.indexOf(item);
      let to = current.length;
      for (let index = 0; index < current.length; index += 1) {
        const row = current[index];
        if (row === item) continue;
        if (clientY < listTop + row.offsetTop + row.offsetHeight / 2) {
          to = index;
          break;
        }
      }
      return to > from ? to - 1 : to;
    };
    const slide = (mutate: () => void) => {
      for (const row of rows()) {
        row.style.transition = "none";
        row.style.transform = "";
      }
      const before = new Map(rows().map((row) => [row, row.offsetTop]));
      mutate();
      paint();
      for (const row of rows()) {
        const dy = (before.get(row) ?? row.offsetTop) - row.offsetTop;
        if (!dy) continue;
        row.style.transform = `translateY(${dy}px)`;
      }
      requestAnimationFrame(() => {
        for (const row of rows()) {
          if (!row.style.transform) continue;
          row.style.transition = "transform 200ms ease";
          row.style.transform = "";
        }
      });
    };
    const moveItem = (item: HTMLElement, to: number) => {
      const current = rows();
      const from = current.indexOf(item);
      if (from < 0 || to < 0 || to === from || to >= current.length) return;
      slide(() => {
        const next = current[to + (to > from ? 1 : 0)];
        if (next) list.insertBefore(item, next);
        else list.appendChild(item);
      });
    };
    list.addEventListener("pointerdown", (event) => {
      if (event.button !== 0) return;
      const item = event.target instanceof Element ? event.target.closest<HTMLElement>("[data-rank-value]") : null;
      if (!item || !list.contains(item)) return;
      event.preventDefault();
      item.focus({ preventScroll: true });
      const pointerId = event.pointerId;
      const startY = event.clientY;
      let moved = false;
      let overlay: HTMLElement | undefined;
      let originTop = 0;
      let originHeight = 0;
      const onMove = (move: PointerEvent) => {
        if (move.pointerId !== pointerId) return;
        if (!moved && Math.abs(move.clientY - startY) < 8) return;
        moved = true;
        move.preventDefault();
        if (!overlay) {
          const box = item.getBoundingClientRect();
          originTop = box.top;
          originHeight = box.height;
          overlay = item.cloneNode(true) as HTMLElement;
          overlay.setAttribute("data-rank-overlay", "");
          overlay.setAttribute("aria-hidden", "true");
          overlay.tabIndex = -1;
          overlay.style.position = "fixed";
          overlay.style.left = `${box.left}px`;
          overlay.style.top = `${box.top}px`;
          overlay.style.width = `${box.width}px`;
          overlay.style.height = `${box.height}px`;
          overlay.style.margin = "0";
          overlay.style.boxSizing = "border-box";
          overlay.style.pointerEvents = "none";
          overlay.style.transition = "none";
          document.body.append(overlay);
          item.setAttribute("data-rank-placeholder", "");
        }
        const nextTop = Math.min(Math.max(0, originTop + move.clientY - startY), Math.max(0, window.innerHeight - originHeight));
        overlay.style.transform = `translateY(${nextTop - originTop}px) scale(1.02)`;
        const from = rows().indexOf(item);
        const to = destination(item, move.clientY);
        if (to !== from) moveItem(item, to);
        const mark = overlay.querySelector("[data-rank-index]");
        const live = item.querySelector("[data-rank-index]");
        if (mark && live) mark.textContent = live.textContent;
      };
      let ended = false;
      const finish = () => {
        if (ended) return;
        ended = true;
        document.removeEventListener("pointermove", onMove);
        document.removeEventListener("pointerup", onEnd);
        document.removeEventListener("pointercancel", onEnd);
        if (!overlay) return;
        item.style.transition = "none";
        item.style.transform = "";
        const slot = item.getBoundingClientRect();
        item.setAttribute("data-rank-settling", "");
        item.style.opacity = "0.5";
        const delta = slot.top - originTop;
        overlay.style.transition = "none";
        let settled = false;
        const settle = () => {
          if (settled) return;
          settled = true;
          overlay?.remove();
          item.removeAttribute("data-rank-placeholder");
          item.removeAttribute("data-rank-settling");
          item.style.opacity = "";
        };
        overlay.addEventListener("transitionend", (endEvent) => {
          if (endEvent.target !== overlay || endEvent.propertyName !== "transform") return;
          settle();
        });
        requestAnimationFrame(() => {
          if (settled || !overlay) return;
          overlay.style.transition = "transform 250ms cubic-bezier(0.18, 0.67, 0.6, 1.22)";
          overlay.style.transform = `translateY(${delta}px) scale(1)`;
        });
        window.setTimeout(settle, 400);
      };
      const onEnd = (end: PointerEvent) => {
        if (end.pointerId !== pointerId) return;
        finish();
      };
      document.addEventListener("pointermove", onMove);
      document.addEventListener("pointerup", onEnd);
      document.addEventListener("pointercancel", onEnd);
    });
    list.addEventListener("keydown", (event) => {
      if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
      const item = event.target instanceof Element ? event.target.closest<HTMLElement>("[data-rank-value]") : null;
      if (!item || !list.contains(item)) return;
      const from = rows().indexOf(item);
      const to = event.key === "ArrowUp" ? from - 1 : from + 1;
      if (to < 0 || to >= rows().length) return;
      event.preventDefault();
      moveItem(item, to);
      item.focus();
    });
  }
}

function mountBlanks(root: HTMLElement) {
  for (const input of root.querySelectorAll<HTMLInputElement>("[data-blank-input]")) {
    const slot = input.closest<HTMLElement>("[data-blank-slot]");
    const line = input.closest<HTMLElement>("[data-blank-line]");
    const mirror = slot?.querySelector<HTMLElement>("[data-blank-mirror]");
    const probe = slot?.querySelector<HTMLElement>("[data-blank-probe]");
    if (!mirror || !probe || !slot || !line) continue;
    const sync = () => {
      const text = input.value.length > 0 ? input.value : (input.placeholder || "\u00a0");
      mirror.textContent = text;
      probe.textContent = text;
      slot.toggleAttribute("data-blank-wrap", probe.scrollWidth > line.clientWidth);
    };
    input.addEventListener("keydown", (event) => {
      if (event.key === "Enter") event.preventDefault();
    });
    input.addEventListener("input", () => {
      const next = input.value.replace(/\n/g, "");
      if (next !== input.value) input.value = next;
      sync();
    });
    sync();
    const box = line.parentElement;
    if (box) new ResizeObserver(sync).observe(box);
  }
}

function collectFiles(root: HTMLElement, questions: Question[]) {
  return questions.flatMap((question) => {
    if (!surveyQuestionFact(question.type)?.file) return [];
    const input = root.querySelector<HTMLInputElement>(`input[type="file"][name="${CSS.escape(question.key)}"]`);
    return [...(input?.files ?? [])].map((file) => ({ key: question.key, file }));
  });
}

function collect(root: HTMLElement, questions: Question[]) {
  return questions.flatMap((question) => {
    const fact = surveyQuestionFact(question.type);
    if (fact?.collect === "display") return [];
    if (fact?.collect === "file") return [{ key: question.key }];
    if (fact?.collect === "rank") {
      const order = [...root.querySelectorAll<HTMLElement>(`[data-rank="${CSS.escape(question.key)}"] [data-rank-value]`)]
        .map((item) => item.dataset.rankValue ?? "")
        .filter(Boolean);
      return [{ key: question.key, text: order.join(",") }];
    }
    if (fact?.collect === "checked") {
      const selected = [...root.querySelectorAll<HTMLInputElement>(`input[name="${CSS.escape(question.key)}"]:checked`)].map((input) => input.value);
      if (fact.multiWhenManyOptions && question.options.length > 1) return { key: question.key, options: selected };
      return { key: question.key, option: selected[0] };
    }
    if (fact?.collect === "number") {
      const choice = root.querySelector<HTMLInputElement>(`input[type="radio"][name="${CSS.escape(question.key)}"]:checked`);
      if (choice) {
        const number = Number(choice.value);
        return { key: question.key, ...(Number.isFinite(number) ? { number } : {}) };
      }
      const range = root.querySelector<HTMLInputElement>(`input[data-scale][name="${CSS.escape(question.key)}"]`);
      if (range) {
        const number = Number(range.value);
        return { key: question.key, ...(Number.isFinite(number) ? { number } : {}) };
      }
      const input = root.querySelector<HTMLInputElement>(`[name="${CSS.escape(question.key)}"]`);
      const number = input?.value.trim() ? Number(input.value) : undefined;
      return { key: question.key, ...(number !== undefined && Number.isFinite(number) ? { number } : {}) };
    }
    if (fact?.collect === "blank") {
      const values = [...root.querySelectorAll<HTMLInputElement>(`input[data-blank="${CSS.escape(question.key)}"]`)].map((input) => input.value);
      return { key: question.key, text: values.join("\n") };
    }
    const field = root.querySelector<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>(`[name="${CSS.escape(question.key)}"]`);
    if (field instanceof HTMLSelectElement) return { key: question.key, option: field.value };
    return { key: question.key, text: field?.value ?? "" };
  });
}

function resetAnswers(root: HTMLElement, questions: Question[]) {
  for (const question of questions) {
    const fact = surveyQuestionFact(question.type);
    if (fact?.skipReset) continue;
    if (fact?.blank) {
      for (const input of root.querySelectorAll<HTMLInputElement>(`input[data-blank="${CSS.escape(question.key)}"]`)) {
        input.value = "";
        input.dispatchEvent(new Event("input", { bubbles: true }));
      }
      continue;
    }
    for (const field of root.querySelectorAll<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>(`[name="${CSS.escape(question.key)}"]`)) {
      if (field instanceof HTMLInputElement && field.type === "hidden") continue;
      if (field instanceof HTMLInputElement && (field.type === "checkbox" || field.type === "radio")) {
        field.checked = false;
        continue;
      }
      if (field instanceof HTMLInputElement && field.type === "file") {
        field.value = "";
        field.dispatchEvent(new Event("change", { bubbles: true }));
        continue;
      }
      if (field instanceof HTMLInputElement && field.type === "range") {
        field.value = field.min;
        continue;
      }
      field.value = "";
    }
  }
}

function announceSuccess(root: HTMLElement, text: string) {
  root.dispatchEvent(new CustomEvent("cms-survey-success", { bubbles: true, detail: { text } }));
}

function report(root: HTMLElement, message: HTMLElement, fallback: string, issue?: AnswerIssue) {
  const presented = surveyProblemNotice(noticeCopy(root, issue), issue, fallback);
  if (!presented.toast) {
    show(message, presented.text);
    return;
  }
  hide(message);
  root.dispatchEvent(new CustomEvent("cms-survey-error", { bubbles: true, detail: { text: presented.text } }));
}

function noticeCopy(root: HTMLElement, issue?: AnswerIssue): SurveyNoticeCopy {
  return {
    required: fieldRequiredCopy(root.dataset.surveyRequiredByField, issue) ?? root.dataset.surveyRequired,
    invalidEmail: root.dataset.surveyInvalidEmail,
    tooLong: root.dataset.surveyTooLong,
    tooManyFiles: root.dataset.surveyTooManyFiles,
    failed: root.dataset.surveyFailed,
  };
}

function fieldRequiredCopy(raw: string | undefined, issue: AnswerIssue | undefined) {
  if (!raw || issue?.code !== "required") return undefined;
  try {
    const copies = JSON.parse(raw) as Record<string, unknown> | null;
    if (!copies || !Object.hasOwn(copies, issue.key)) return undefined;
    const copy = copies[issue.key];
    return typeof copy === "string" ? copy.trim() || undefined : undefined;
  } catch {
    return undefined;
  }
}

function done(reference?: string) {
  const block = document.createElement("p");
  block.className = "mt-4 text-sm text-foreground";
  block.dataset.surveyDone = "";
  if (reference) block.textContent = reference;
  return block;
}

function show(message: HTMLElement, text: string) {
  message.textContent = text;
  message.hidden = false;
}

function hide(message: HTMLElement) {
  message.textContent = "";
  message.hidden = true;
}

function readPayload(text: string | null | undefined): SurveyPayload | undefined {
  if (!text) return undefined;
  try {
    const parsed = JSON.parse(text) as SurveyPayload;
    if (!parsed?.id || !Array.isArray(parsed.questions)) return undefined;
    return parsed;
  } catch {
    return undefined;
  }
}

export async function readSurveyReceipt(response: Response) {
  const parsed = await response.json().catch(() => undefined) as {
    data?: { status?: unknown; replayed?: unknown; reference?: unknown };
    error?: { code?: unknown; message?: unknown };
  } | undefined;
  if (!response.ok) {
    const { code, message } = parsed?.error ?? {};
    const rejected = (response.status === 400 && code === "survey_invalid")
      || (response.status === 404 && code === "survey_not_found")
      || (response.status === 409 && code === "survey_conflict");
    return { rejected, message: typeof message === "string" ? message : "" };
  }
  const { status, replayed, reference } = parsed?.data ?? {};
  if (status !== "submitted" || typeof replayed !== "boolean") return {};
  return { data: { replayed, reference: typeof reference === "string" ? reference : undefined } };
}
