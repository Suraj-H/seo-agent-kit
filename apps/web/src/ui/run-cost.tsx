"use client";
import { useEffect, useRef, useState } from "react";
import { number } from "./bits";

const dollars = (micros: number) => `$${(micros / 1e6).toFixed(2)}`;

/** What the current selection would use, before the person starts the run. The database applies the same limits again. */
export function RunCost({
  prompts,
  modes,
  observationsLeft,
  microsLeft,
  live,
}: {
  prompts: number;
  modes: { value: string; micros: number }[];
  observationsLeft: number;
  microsLeft: number;
  live: boolean;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [chosen, setChosen] = useState({ prompts, modes: modes.map((m) => m.value) });
  useEffect(() => {
    const form = box.current?.closest("form");
    if (!form) return;
    const read = () => {
      const data = new FormData(form);
      setChosen({ prompts: data.getAll("prompts").length, modes: data.getAll("modes").map(String) });
    };
    // A reset changes the boxes only after its event.
    const later = () => setTimeout(read);
    form.addEventListener("change", read);
    form.addEventListener("reset", later);
    return () => {
      form.removeEventListener("change", read);
      form.removeEventListener("reset", later);
    };
  }, []);
  const count = chosen.prompts * chosen.modes.length;
  const micros = chosen.prompts * modes.filter((m) => chosen.modes.includes(m.value)).reduce((sum, m) => sum + m.micros, 0);
  const over = count > observationsLeft || (live && micros > microsLeft);
  return (
    <div ref={box} aria-live="polite">
      <p>
        This run asks {number(count)} {count === 1 ? "question" : "questions"}. {number(observationsLeft)} are left this month.{" "}
        {live ? `It can cost up to ${dollars(micros)}, and ${dollars(microsLeft)} is left.` : "Synthetic runs cost nothing."}
      </p>
      {over && <p className="bad">This is more than your plan has left, so the run will be refused.</p>}
    </div>
  );
}
