"use client";

import { useState } from "react";
import { plainPrompt, type Model, type Step } from "@/lib/chain-lab";
import ui from "../../ui.module.css";
import styles from "./chain.module.css";

type Props = {
  defaults?: Partial<Pick<Step, "name" | "input" | "prompt" | "model_id">>;
  models: Model[];
  errors: Record<string, string>;
  /** The step number this form is for. */
  position: number;
  /** Show one-click starting points (for new steps). */
  suggest?: boolean;
};

/** One-click starting points for a new step. */
const IDEAS = [
  {
    label: "Describe the photo",
    sees: true,
    prompt:
      "Describe what's in this photo: the setting, who or what is in it, what they're doing, their expressions, and anything odd or out of place.",
  },
  {
    label: "Find what's funny",
    sees: false,
    prompt: "List 3 different funny angles on this photo (an exaggeration, a relatable confession, an absurd twist), one or two sentences each.",
  },
  {
    label: "Write captions",
    sees: true,
    prompt: "Write short, funny captions for the photo for college students in New York, each from a different angle.",
  },
];

/** The fields of a step, shared by "add step" and "edit step". */
export function StepFields({ defaults = {}, models, errors, position, suggest = false }: Props) {
  const [prompt, setPrompt] = useState(plainPrompt(defaults.prompt ?? ""));
  const [name, setName] = useState(defaults.name ?? "");
  const [sees, setSees] = useState(defaults.input ? defaults.input !== "previous" : position === 1);

  return (
    <div className={styles.fields}>
      {suggest && (
        <div className={styles.ideas}>
          <span>Start from:</span>
          {IDEAS.map((idea) => (
            <button
              key={idea.label}
              type="button"
              className="btn btn-sm"
              onClick={() => {
                setPrompt(idea.prompt);
                setName(idea.label);
                setSees(idea.sees);
              }}
            >
              {idea.label}
            </button>
          ))}
        </div>
      )}

      <label className="field">
        <span>What should this step do?</span>
        <textarea
          name="prompt"
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
          maxLength={4000}
          rows={4}
          required
          placeholder={position === 1 ? "e.g. Describe what's in this photo." : "e.g. Find what's funny about it."}
          aria-invalid={Boolean(errors.prompt)}
          className={styles.plainText}
        />
        <small>
          {position === 1
            ? "Write it in plain English."
            : `It automatically gets step ${position - 1}'s result. Write it in plain English.`}
        </small>
        {errors.prompt && <small className={ui.fieldError}>{errors.prompt}</small>}
      </label>

      <label className={styles.check}>
        <input type="checkbox" name="sees_image" checked={sees} onChange={(e) => setSees(e.target.checked)} />
        Let this step see the photo
      </label>

      <details className={styles.advanced} open={Boolean(errors.name) || undefined}>
        <summary>More options</summary>
        <div className={styles.fieldRow}>
          <label className="field">
            <span>Name</span>
            <input
              name="name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              maxLength={80}
              placeholder="Uses the first few words if empty"
              aria-invalid={Boolean(errors.name)}
            />
            {errors.name && <small className={ui.fieldError}>{errors.name}</small>}
          </label>
          <label className="field">
            <span>Model</span>
            <select name="model_id" defaultValue={defaults.model_id ?? ""}>
              <option value="">Auto</option>
              {models.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name}
                  {m.is_active ? "" : " (inactive)"}
                </option>
              ))}
            </select>
          </label>
        </div>
      </details>
    </div>
  );
}
