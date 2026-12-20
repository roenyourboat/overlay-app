import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import "./Panel.css";

interface AnswerToken {
  token: string;
}

export default function Panel() {
  const [answers, setAnswers] = useState<string[]>([]);

  useEffect(() => {
    // Fetch the first token when panel mounts
    (async () => {
      try {
        const result = await invoke<AnswerToken>("ask");
        if (result && result.token) {
          setAnswers((prev) => [...prev, result.token]);
        }
      } catch (error) {
        console.error("Failed to fetch initial answer:", error);
      }
    })();
  }, []);

  return (
    <div id="overlay-panel">
      <h2>Overlay Panel</h2>
      <div id="answers-container">
        {answers.length === 0 ? (
          <p className="placeholder">Waiting for answer...</p>
        ) : (
          answers.map((answer, index) => (
            <div key={index} className="answer-item">{answer}</div>
          ))
        )}
      </div>
    </div>
  );
}