import { escapeHtml, toggleHidden } from "../html.js";
import { canSeeEveryone, homeRoute } from "../session.js";
import {
    MAX_ATTEMPTS,
    MAX_QUESTIONS,
    REVIEW,
    clampAttemptLimit,
    createQuizDoc,
    describeDataError,
    fetchQuizDoc,
    fetchQuizQuestions,
    quizAttemptLimit,
    quizReviewNote,
    quizReviewStatus,
    saveQuizQuestions,
    submitQuizForReview,
    updateQuizDoc,
    withdrawQuizFromReview
} from "../data.js";

const DEFAULT_OPTIONS = 2;
const MAX_OPTIONS = 4;

function blankQuestion() {
    return {
        id: null,
        type: "single",
        question: "",
        options: Array.from({ length: DEFAULT_OPTIONS }, (_, index) => ({
            id: null,
            text: "",
            correct: index === 0
        })),
        imageUrl: "",
        explanation: ""
    };
}

/** Firestore stores correct_option_id as an Array of option ids, even for single choice. */
function fromDoc(question) {
    const raw = question.correct_option_id;
    const correctIds = (Array.isArray(raw) ? raw : raw ? [raw] : []).map(String);
    const options = (Array.isArray(question.options) ? question.options : []).map((option) => ({
        id: String(option.id ?? ""),
        text: String(option.text ?? ""),
        correct: correctIds.includes(String(option.id ?? ""))
    }));

    return {
        id: question.id,
        type: question.type === "multiple" ? "multiple" : "single",
        question: String(question.question ?? ""),
        options: options.length ? options : blankQuestion().options,
        imageUrl: String(question.image_url ?? ""),
        explanation: String(question.explanation ?? "")
    };
}

function questionCard(question, index, total) {
    const options = question.options
        .map((option, optionIndex) => {
            const inputType = question.type === "multiple" ? "checkbox" : "radio";
            const toggle =
                question.type === "multiple"
                    ? `<input type="checkbox" data-option-correct="${optionIndex}" ${option.correct ? "checked" : ""} />`
                    : `<input type="radio" name="correct-${index}" data-option-correct="${optionIndex}" ${option.correct ? "checked" : ""} />`;

            return `
                <li class="option-row">
                    <label class="option-toggle" title="Mark as a correct answer">${toggle}</label>
                    <input type="text" data-option-text="${optionIndex}" value="${escapeHtml(option.text)}"
                           placeholder="Option text" />
                    <button type="button" class="btn btn-ghost btn-small btn-danger"
                            data-remove-option="${optionIndex}">Remove</button>
                </li>
            `;
        })
        .join("");

    return `
        <article class="question-editor" data-question="${index}">
            <header class="question-editor-head">
                <h3>Question ${index + 1}</h3>
                <div class="question-order-actions">
                    <button type="button" class="btn btn-ghost btn-small" data-move-question="-1"
                            title="Move up"${index === 0 ? " disabled" : ""}>&uarr;</button>
                    <button type="button" class="btn btn-ghost btn-small" data-move-question="1"
                            title="Move down"${index === total - 1 ? " disabled" : ""}>&darr;</button>
                    <button type="button" class="btn btn-ghost btn-small btn-danger" data-remove-question="${index}">Remove question</button>
                </div>
            </header>

            <div class="field">
                <label>Type</label>
                <select data-question-type="${index}">
                    <option value="single"${question.type === "single" ? " selected" : ""}>Single answer</option>
                    <option value="multiple"${question.type === "multiple" ? " selected" : ""}>Multiple answers</option>
                </select>
            </div>

            <div class="field">
                <label>Question text</label>
                <textarea data-question-text="${index}" rows="2">${escapeHtml(question.question)}</textarea>
            </div>

            <div class="field">
                <label>Options <span class="muted small">(tick the correct answer — up to ${MAX_OPTIONS})</span></label>
                <ul class="option-edit-list">${options}</ul>
                ${
                    question.options.length < MAX_OPTIONS
                        ? `<button type="button" class="btn btn-ghost btn-small" data-add-option="${index}">Add option</button>`
                        : `<span class="muted small">Maximum of ${MAX_OPTIONS} options reached.</span>`
                }
            </div>

            <div class="field">
                <label>Explanation <span class="muted small">(optional)</span></label>
                <textarea data-question-explanation="${index}" rows="2">${escapeHtml(question.explanation)}</textarea>
            </div>
        </article>
    `;
}

export function mount(root, ctx) {
    const { session } = ctx;
    const quizId = ctx.params?.quizId ?? "";
    // Where Cancel and a successful save go. A coordinator is allowed into this
    // editor, so "#/teacher" would dump them on a dashboard that is not theirs:
    // the caller may name its own return path (the review queue does), otherwise
    // fall back to wherever this account actually belongs.
    const requestedBack = String(ctx.params?.back ?? "");
    const backTo = requestedBack.startsWith("/") ? requestedBack : homeRoute();
    // The teacher dashboard passes how many attempts this quiz already has, so
    // reordering can warn instead of silently breaking old reviews.
    const attempts = Number(ctx.params?.attempts ?? 0) || 0;
    const state = {
        name: "",
        questions: [blankQuestion()],
        existingIds: [],
        visible: false,
        attemptLimit: 0,
        reviewStatus: REVIEW.DRAFT,
        reviewNote: "",
        loading: Boolean(quizId)
    };


    /** Reviews recorded before question ids existed identify questions by position. */
    const confirmPositionChange = (action) => {
        if (attempts <= 0) return true;
        return window.confirm(
            `${attempts} attempt(s) already recorded.\n\n` +
                `Reviews recorded before the game stored question IDs identify a question by its position, ` +
                `so ${action} can make those reviews point at the wrong question.\n\n` +
                "Continue?"
        );
    };

    root.innerHTML = `
        <section class="card">
            <h1>${quizId ? "Edit quiz" : "New quiz"}</h1>
            <p class="muted" id="editor-status">${quizId ? "Loading quiz…" : "Give the quiz a name, then add your questions."}</p>
            <div id="review-panel"></div>

            <div class="form">
                <div class="field">
                    <label for="quiz-name">Quiz name</label>
                    <input id="quiz-name" type="text" value="" placeholder="e.g. Quiz Sejarah" />
                </div>

                <div class="field">
                    <label class="check-row">
                        <input id="quiz-visible" type="checkbox" />
                        <span>Visible to students</span>
                    </label>
                    <p class="muted small">
                        Only an approved quiz can be shown. Unticking hides an approved quiz again; the
                        game reads the same <code class="mono">visible</code> field.
                    </p>
                </div>

                <div class="field">
                    <label for="quiz-attempts">Attempts allowed per student</label>
                    <input id="quiz-attempts" type="number" min="0" max="${MAX_ATTEMPTS}" step="1"
                           inputmode="numeric" placeholder="0" />
                    <p class="muted small">
                        Leave empty or 0 for unlimited. The game stops offering the quiz once a
                        student has used them all; their previous results stay visible.
                    </p>
                </div>
            </div>

            <div id="questions"></div>

            <p class="alert error hidden" role="alert"></p>

            <div class="form-actions">
                <button class="btn btn-ghost" type="button" id="add-question">Add question</button>
                <button class="btn" type="button" id="save-quiz" disabled>Save quiz</button>
                <button class="btn btn-ghost hidden" type="button" id="review-action"></button>
                <a class="btn btn-ghost" href="#${escapeHtml(backTo)}">Cancel</a>
            </div>
        </section>
    `;

    const status = root.querySelector("#editor-status");
    const nameInput = root.querySelector("#quiz-name");
    const visibleInput = root.querySelector("#quiz-visible");
    const attemptsInput = root.querySelector("#quiz-attempts");
    const questionsHost = root.querySelector("#questions");
    const errorBox = root.querySelector(".alert.error");
    const saveButton = root.querySelector("#save-quiz");
    const addButton = root.querySelector("#add-question");
    const reviewPanel = root.querySelector("#review-panel");
    const reviewButton = root.querySelector("#review-action");

    const showError = (message) => {
        errorBox.textContent = message;
        errorBox.classList.remove("hidden");
    };

    /**
     * The review state is the only thing that decides whether a student can see
     * this quiz, so the editor says it plainly and disables the visibility box
     * until the coordinator has approved it (the rules refuse it anyway).
     */
    const renderReview = () => {
        if (!quizId) {
            reviewPanel.innerHTML =
                '<p class="muted small">New quizzes are saved as a draft and stay invisible until the academic coordinator approves them. Save this one first, then submit it for review.</p>';
            // Nothing to submit yet, and a new quiz is never visible: the box is
            // disabled and clear rather than ticked-but-frozen.
            toggleHidden(reviewButton, true);
            visibleInput.checked = false;
            visibleInput.disabled = true;
            return;
        }

        const status = state.reviewStatus;
        const note = state.reviewNote ? ` — “${state.reviewNote}”` : "";
        const text =
            {
                draft: "Draft: not visible to students.",
                pending: "Submitted: waiting for the academic coordinator.",
                approved: "Approved: students can play this quiz.",
                rejected: `Rejected: fix the quiz and resubmit${note}`
            }[status] ?? `Status: ${status}`;

        reviewPanel.innerHTML = `<p class="alert ${
            status === REVIEW.REJECTED ? "error" : "ok"
        }" role="status">${escapeHtml(text)}</p>`;

        if (status === REVIEW.DRAFT || status === REVIEW.REJECTED) {
            toggleHidden(reviewButton, false);
            reviewButton.dataset.reviewAction = "submit";
            reviewButton.textContent = "Submit for review";
        } else if (status === REVIEW.PENDING) {
            toggleHidden(reviewButton, false);
            reviewButton.dataset.reviewAction = "withdraw";
            reviewButton.textContent = "Withdraw submission";
        } else {
            toggleHidden(reviewButton, true);
        }

        visibleInput.disabled = status !== REVIEW.APPROVED;
    };

    reviewButton.addEventListener("click", async () => {
        const action = reviewButton.dataset.reviewAction;
        reviewButton.disabled = true;
        errorBox.classList.add("hidden");
        try {
            if (action === "submit") await submitQuizForReview(quizId);
            else await withdrawQuizFromReview(quizId);

            const quiz = await fetchQuizDoc(quizId);
            state.reviewStatus = quizReviewStatus(quiz);
            state.reviewNote = quizReviewNote(quiz);
            visibleInput.checked = quiz?.visible === true;
            renderReview();
        } catch (error) {
            console.error("Review action failed", error);
            showError(describeDataError(error));
        } finally {
            reviewButton.disabled = false;
        }
    });

    // The native `max` attribute only marks the field invalid — it never stops a
    // typed value — so pull the number back into range as soon as the field is
    // left. Empty means unlimited and is left alone.
    attemptsInput.addEventListener("change", () => {
        if (attemptsInput.value.trim() === "") return;
        const clamped = String(clampAttemptLimit(attemptsInput.value));
        if (attemptsInput.value !== clamped) attemptsInput.value = clamped;
    });

    const renderQuestions = () => {
        questionsHost.innerHTML =
            state.questions.length === 0
                ? '<p class="empty">No questions yet. Use “Add question”.</p>'
                : state.questions
                      .map((question, index) => questionCard(question, index, state.questions.length))
                      .join("");
        addButton.disabled = state.questions.length >= MAX_QUESTIONS;
    };

    /** Pulls every field back out of the DOM into state (no re-render while typing). */
    const readForm = () => {
        state.name = nameInput.value;
        state.visible = visibleInput.checked;
        state.attemptLimit = clampAttemptLimit(attemptsInput.value);

        state.questions.forEach((question, index) => {
            const host = questionsHost.querySelector(`[data-question="${index}"]`);
            if (!host) return;

            question.type = host.querySelector(`[data-question-type="${index}"]`).value;
            question.question = host.querySelector(`[data-question-text="${index}"]`).value;
            // imageUrl is intentionally not read from the DOM: the field was
            // removed from the UI, and the existing value is preserved as-is.
            question.explanation = host.querySelector(`[data-question-explanation="${index}"]`).value;

            question.options.forEach((option, optionIndex) => {
                const textInput = host.querySelector(`[data-option-text="${optionIndex}"]`);
                const toggle = host.querySelector(`[data-option-correct="${optionIndex}"]`);
                if (textInput) option.text = textInput.value;
                if (toggle) option.correct = toggle.checked;
            });
        });
    };

    const validate = () => {
        if (!state.name.trim()) return "Give the quiz a name.";

        if (state.questions.length === 0) return "Add at least one question.";

        for (const [index, question] of state.questions.entries()) {
            if (!question.question.trim()) return `Question ${index + 1} has no text.`;

            if (question.options.length > MAX_OPTIONS) {
                return `Question ${index + 1} has ${question.options.length} options; the maximum is ${MAX_OPTIONS}.`;
            }

            const filled = question.options.filter((option) => option.text.trim() !== "");
            if (filled.length < 2) return `Question ${index + 1} needs at least two options with text.`;
            if (filled.length > MAX_OPTIONS) return `Question ${index + 1} can have at most ${MAX_OPTIONS} options.`;

            const correct = question.options.filter((option) => option.correct && option.text.trim() !== "");
            if (correct.length === 0) return `Question ${index + 1} has no correct answer ticked.`;
            if (question.type === "single" && correct.length > 1) {
                return `Question ${index + 1} is single-answer but has ${correct.length} correct options ticked.`;
            }
        }

        return null;
    };

    questionsHost.addEventListener("click", (event) => {
        const target = event.target;
        if (!(target instanceof HTMLElement)) return;

        if (target.matches("[data-add-option]")) {
            readForm();
            const index = Number(target.dataset.addOption);
            const question = state.questions[index];

            if (question.options.length >= MAX_OPTIONS) {
                showError(`A question can have at most ${MAX_OPTIONS} options.`);
                return;
            }

            question.options.push({ id: null, text: "", correct: false });
            renderQuestions();
            return;
        }

        if (target.matches("[data-remove-option]")) {
            readForm();
            const card = target.closest("[data-question]");
            const index = Number(card.dataset.question);
            const optionIndex = Number(target.dataset.removeOption);
            const question = state.questions[index];

            if (question.options.length <= 2) {
                showError("A question needs at least two options.");
                return;
            }

            question.options.splice(optionIndex, 1);
            if (!question.options.some((option) => option.correct)) question.options[0].correct = true;
            renderQuestions();
            return;
        }

        if (target.matches("[data-remove-question]")) {
            readForm();
            const index = Number(target.dataset.removeQuestion);
            if (!confirmPositionChange("removing a question")) return;
            state.questions.splice(index, 1);
            renderQuestions();
            return;
        }

        if (target.matches("[data-move-question]")) {
            readForm();
            const card = target.closest("[data-question]");
            const index = Number(card.dataset.question);
            const offset = Number(target.dataset.moveQuestion);
            const next = index + offset;

            if (next < 0 || next >= state.questions.length) return;
            if (!confirmPositionChange("moving a question")) return;

            // Swapping in the array is enough: `order` is written from the index on save.
            const [moved] = state.questions.splice(index, 1);
            state.questions.splice(next, 0, moved);
            renderQuestions();
        }
    });

    // Switching single <-> multiple changes the toggle widget, so re-render.
    questionsHost.addEventListener("change", (event) => {
        const target = event.target;
        if (!(target instanceof HTMLElement)) return;
        if (!target.matches("[data-question-type]")) return;

        readForm();
        const index = Number(target.dataset.questionType);
        const question = state.questions[index];

        if (question.type === "single") {
            const firstCorrect = question.options.findIndex((option) => option.correct);
            question.options.forEach((option, optionIndex) => {
                option.correct = optionIndex === (firstCorrect === -1 ? 0 : firstCorrect);
            });
        }

        renderQuestions();
    });

    addButton.addEventListener("click", () => {
        // Silently capped: no message, the button simply stops adding.
        if (state.questions.length >= MAX_QUESTIONS) return;
        readForm();
        state.questions.push(blankQuestion());
        renderQuestions();
    });

    saveButton.addEventListener("click", async () => {        readForm();
        errorBox.classList.add("hidden");

        const problem = validate();
        if (problem) {
            showError(problem);
            return;
        }

        saveButton.disabled = true;
        saveButton.textContent = "Saving…";

        try {
            let id = quizId;
            if (id) {
                await updateQuizDoc(id, state.name.trim(), state.visible, state.attemptLimit);
            } else {
                // Created as a draft: the visibility box is disabled until the
                // academic coordinator approves it.
                id = await createQuizDoc(session.user.uid, state.name.trim(), state.attemptLimit);
            }

            await saveQuizQuestions(id, state.questions, state.existingIds);

            if (!quizId) {
                // A brand-new quiz goes straight back into its own editor: the
                // next step is "Submit for review", and that button lives here.
                window.location.hash = `#/quiz-editor?quizId=${encodeURIComponent(
                    id
                )}&back=${encodeURIComponent(backTo)}`;
            } else {
                window.location.hash = `#${backTo}`;
            }
        } catch (error) {
            console.error("Save quiz failed", error);
            showError(describeDataError(error));
            saveButton.disabled = false;
            saveButton.textContent = "Save quiz";
        }
    });

    if (!quizId) {
        saveButton.disabled = false;
        renderReview();
        renderQuestions();
        nameInput.focus();
        return;
    }

    (async () => {
        try {
            const [quiz, questions] = await Promise.all([fetchQuizDoc(quizId), fetchQuizQuestions(quizId)]);
            if (!quiz) {
                showError("That quiz no longer exists.");
                return;
            }
            // Admins may edit any quiz; teachers only their own.
            if (quiz.teacherId && quiz.teacherId !== session.user.uid && !canSeeEveryone(session)) {
                showError("This quiz belongs to another teacher, so it can't be edited here.");
                return;
            }

            state.name = quiz.name ?? "";
            state.visible = quiz.visible !== false;
            state.attemptLimit = quizAttemptLimit(quiz);
            state.reviewStatus = quizReviewStatus(quiz);
            state.reviewNote = quizReviewNote(quiz);
            state.questions = questions.length ? questions.map(fromDoc) : [blankQuestion()];
            state.existingIds = questions.map((question) => question.id);

            nameInput.value = state.name;
            visibleInput.checked = state.visible;
            attemptsInput.value = state.attemptLimit > 0 ? String(state.attemptLimit) : "";

            // Editing someone else's quiz is a coordinator path; say so plainly.
            const hiddenNote = state.visible ? "" : " Currently hidden from students.";
            const attemptNote = attempts > 0 ? ` ${attempts} attempt(s) recorded.` : "";
            if (quiz.teacherId && quiz.teacherId !== session.user.uid) {
                status.textContent = `Editing a quiz owned by another teacher (coordinator access). ${questions.length} question(s).${hiddenNote}${attemptNote}`;
            } else {
                status.textContent = `${questions.length} question(s). Changes replace the quiz contents when you save.${hiddenNote}${attemptNote}`;
            }

            renderReview();
            renderQuestions();
            saveButton.disabled = false;
        } catch (error) {
            console.error("Load quiz failed", error);
            showError(describeDataError(error));
        }
    })();
}
