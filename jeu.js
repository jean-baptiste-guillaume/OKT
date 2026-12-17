(() => {
  const rounds = [
    { correct: "a", durations: [20, 16] },
    { correct: "b", durations: [27, 17] },
    { correct: "a", durations: [27, 16] },
    { correct: "b", durations: [21, 18] },
  ].slice(0, window.defiRoundCount);
  const steps = [
    { id: "preference", label: "Ton avis", question: "Avec quel extrait as-tu le mieux compris ?" },
    { id: "comment", label: "Ton observation", question: "Selon toi, quel détail a fait la différence ?" },
    { id: "guess", label: "Ton pronostic", question: "Selon toi, dans quelle vidéo le formateur ou la formatrice s’est appuyé sur un prompteur pour dérouler son discours ?" },
  ];
  const byId = id => document.getElementById(id);
  const videos = [byId("video-a"), byId("video-b")];
  const webMode = window.defiDelivery === "web";
  const endpoint = webMode && window.defiResultsEndpoint;
  const sessionKey = "oktogone:defi-prompteur:web:v2";
  const state = { version: 1, responses: [] };
  let round = 0;
  let step = 0;
  let draft = {};
  let sound = true;
  let session;
  let audio;

  function setLmsError(error) {
    byId("lms-error").textContent = error?.message || "";
    byId("lms-error").hidden = !error;
  }

  function show(view) {
    ["intro", "game", "results"].forEach(id => { byId(id).hidden = view !== id; });
    byId("progress").hidden = view === "intro";
    if (view !== "game") videos.forEach(video => video.pause());
  }

  function progress(finished = false) {
    byId("round-status").textContent = finished
      ? (rounds.length === 1 ? "Manche terminée" : rounds.length + " manches terminées")
      : "Manche " + (round + 1) + " sur " + rounds.length;
    const marks = rounds.map((_, index) => {
      const mark = document.createElement("i");
      mark.dataset.state = finished || index < round ? "done" : index === round ? "current" : "";
      return mark;
    });
    byId("segments").replaceChildren(...marks);
  }

  function renderRound() {
    show("game");
    progress();
    videos.forEach((video, index) => {
      const letter = index === 0 ? "a" : "b";
      const asset = "media/" + (round + 1) + "-" + letter;
      video.pause();
      video.poster = asset + ".jpg";
      video.src = asset + ".mp4";
      byId("duration-" + letter).textContent = rounds[round].durations[index] + " s";
    });
    renderQuestion();
  }

  function renderQuestion() {
    const current = steps[step];
    byId("questions").hidden = false;
    byId("feedback").hidden = true;
    byId("question-error").hidden = true;
    byId("back").hidden = step === 0;
    byId("question-count").textContent = (step + 1) + "/3 · " + current.label;
    byId("question-title").textContent = current.question;
    const field = byId("field");
    field.replaceChildren(byId(current.id + "-template").content.cloneNode(true));
    if (current.id === "comment") {
      const textarea = byId("comment");
      textarea.value = draft.comment || "";
      const updateComment = () => {
        draft.comment = textarea.value;
        byId("next").textContent = textarea.value.trim() ? "Continuer" : "Passer cette question";
      };
      textarea.addEventListener("input", updateComment);
      updateComment();
    } else {
      byId("next").textContent = current.id === "guess" ? "Valider mon pronostic" : "Continuer";
      const choices = field.querySelectorAll("button[data-choice]");
      for (const button of choices) {
        button.setAttribute("aria-pressed", String(button.dataset.choice === draft[current.id]));
        button.addEventListener("click", () => {
          draft[current.id] = button.dataset.choice;
          for (const choice of choices) choice.setAttribute("aria-pressed", String(choice === button));
          byId("question-error").hidden = true;
        });
      }
    }
    byId("question-title").focus();
  }

  function getAudio() {
    if (!sound || !window.AudioContext) return null;
    audio ||= new AudioContext();
    if (audio.state === "suspended") audio.resume().catch(() => {});
    return audio;
  }

  function playCue(correct) {
    try {
      const ctx = getAudio();
      if (!ctx) return;
      const tones = correct ? [659, 880, 1047] : [392, 330];
      tones.forEach((frequency, index) => {
        const oscillator = ctx.createOscillator();
        const level = ctx.createGain();
        const start = ctx.currentTime + index * .085;
        oscillator.type = "sine";
        oscillator.frequency.value = frequency;
        level.gain.setValueAtTime(.001, start);
        level.gain.exponentialRampToValueAtTime(.095, start + .012);
        level.gain.exponentialRampToValueAtTime(.001, start + .21);
        oscillator.connect(level).connect(ctx.destination);
        oscillator.start(start);
        oscillator.stop(start + .22);
      });
    } catch { /* The visual feedback also works when audio is unavailable. */ }
  }

  function interactionRecords(responses) {
    return responses.flatMap((answer, index) => {
      const number = index + 1;
      const prefix = "urn:oktogone:defi-prompteur:manche-" + number + ":";
      const title = "Manche " + number + " — ";
      const items = [{
        id: prefix + "preference", title: title + "Préférence vidéo",
        type: "choice", response: answer.preference, timestamp: answer.timestamp,
      }];
      if (answer.comment) items.push({
        id: prefix + "observation", title: title + "Observation libre",
        type: "long-fill-in", response: "{lang=fr}" + answer.comment, timestamp: answer.timestamp,
      });
      items.push({
        id: prefix + "pronostic", title: title + "Identification du prompteur",
        type: "choice", response: answer.guess, correct: rounds[index].correct, timestamp: answer.timestamp,
      });
      return items;
    });
  }

  function correctCount(responses) {
    return responses.filter((answer, index) => answer.guess === rounds[index].correct).length;
  }

  function openWebSession() {
    return {
      preview: false,
      read() {
        try {
          return sessionStorage.getItem(sessionKey) || "";
        } catch {
          return "";
        }
      },
      save(_records, nextState) {
        try {
          sessionStorage.setItem(sessionKey, JSON.stringify(nextState));
        } catch {
          // The current tab still holds the answers when storage is unavailable.
        }
      },
      close() {},
    };
  }

  function prepareEmail(score, total) {
    const lines = state.responses.map((answer, index) => {
      const correct = rounds[index].correct;
      const [letter, strength] = answer.preference.split("_", 2);
      const mode = letter === correct ? "avec prompteur" : "sans prompteur";
      const preference = answer.preference === "equivalents" ? "équivalents" :
        `${letter.toUpperCase()}, ${strength === "nettement" ? "nettement" : "un peu"} (${mode})`;
      const guess = `${answer.guess.toUpperCase()} (${answer.guess === correct ? "juste" : "incorrect"})`;
      const comment = answer.comment.replace(/\s+/gu, " ").trim() || "—";
      return `Manche ${index + 1} | Compréhension : ${preference} | Pronostic : ${guess} | Observation : ${comment}`;
    });
    const body = [`Score : ${score}/${total}`, "", ...lines].join("\r\n");
    // URLSearchParams also normalizes Unicode pasted from other apps.
    const query = new URLSearchParams({ subject: "Résultat défi prompteur", body });
    byId("email-results").href = "mailto:jean-baptiste.guillaume@visiplus.com?" +
      query.toString().replace(/\+/g, "%20");
    byId("result-text").value = body;
  }

  function postResults(payload) {
    return new Promise((resolve, reject) => {
      const nonce = crypto.randomUUID();
      const frame = document.createElement("iframe");
      frame.name = "defi-" + nonce;
      frame.hidden = true;
      frame.title = "Transmission des réponses";
      const form = document.createElement("form");
      form.hidden = true;
      form.method = "POST";
      form.action = endpoint;
      form.target = frame.name;
      for (const [name, value] of Object.entries({ nonce, payload: JSON.stringify(payload) })) {
        const input = document.createElement("input");
        input.type = "hidden";
        input.name = name;
        input.value = value;
        form.append(input);
      }

      const timeout = setTimeout(() => finish(false), 20000);
      function finish(ok) {
        clearTimeout(timeout);
        window.removeEventListener("message", receive);
        frame.remove();
        form.remove();
        if (ok) resolve();
        else reject(new Error("Confirmation non reçue"));
      }
      function receive(event) {
        const receipt = event.data;
        if (/^https:\/\/(?:[a-z0-9-]+-)?script\.googleusercontent\.com$/.test(event.origin) &&
            receipt?.type === "defi-prompteur:receipt" && receipt.nonce === nonce) {
          finish(receipt.ok === true);
        }
      }
      window.addEventListener("message", receive);
      document.body.append(frame, form);
      form.submit();
    });
  }

  async function saveResults() {
    const status = byId("collection-status");
    const retry = byId("collection-retry");
    byId("collection").hidden = false;
    byId("share-results").hidden = true;
    retry.hidden = true;
    if (state.reported) {
      status.textContent = "Tes réponses sont enregistrées.";
      return;
    }

    status.textContent = "Enregistrement de tes réponses en cours…";
    try {
      await postResults({
        id: state.attemptId,
        responses: state.responses.map(({ preference, guess, comment }) => ({ preference, guess, comment })),
      });
      state.reported = true;
      session.save([], state);
      status.textContent = "Tes réponses sont enregistrées.";
    } catch {
      status.textContent = "Nous n’avons pas reçu la confirmation. Tu peux réessayer ou utiliser le brouillon de secours.";
      retry.hidden = false;
      byId("share-results").hidden = false;
    }
  }

  function submitRound() {
    if (state.responses.length !== round) return;
    videos.forEach(video => video.pause());
    const answer = { ...draft, comment: (draft.comment || "").trim(),
      timestamp: new Date().toISOString().replace(/\.\d{3}Z$/, "Z") };
    const responses = [...state.responses, answer];
    const complete = responses.length === rounds.length;
    try {
      session.save(webMode ? [] : interactionRecords(responses), { ...state, responses },
        complete ? correctCount(responses) / rounds.length : null);
      state.responses = responses;
      setLmsError(null);
    } catch (error) {
      setLmsError(error);
      return;
    }

    const correct = answer.guess === rounds[round].correct;
    byId("questions").hidden = true;
    byId("feedback").dataset.correct = String(correct);
    byId("feedback-icon").textContent = correct ? "✓" : "×";
    byId("feedback-title").textContent = correct ? "Bien vu, +1 point !" : "Cette fois, 0 point.";
    byId("feedback-detail").textContent = "Le prompteur a été utilisé dans l’extrait " + rounds[round].correct.toUpperCase() + ".";
    byId("advance").textContent = complete ? "Voir mon bilan →" : "Manche suivante →";
    byId("feedback").hidden = false;
    byId("feedback-title").focus();
    playCue(correct);
  }

  function showResults(moveFocus = true) {
    show("results");
    progress(true);
    const total = rounds.length;
    const score = correctCount(state.responses);
    byId("score").textContent = score + " / " + total;
    byId("detection-summary").textContent = "Tu as reconnu le prompteur dans " + score +
      (score === 1 ? " paire." : " paires.");
    const tally = { p: 0, n: 0, e: 0 };
    state.responses.forEach((answer, index) => {
      if (answer.preference === "equivalents") tally.e++;
      else if (answer.preference[0] === rounds[index].correct) tally.p++;
      else tally.n++;
    });
    byId("pref-p").textContent = tally.p;
    byId("pref-n").textContent = tally.n;
    byId("pref-e").textContent = tally.e;
    const summary = tally.e === total
      ? "Tu as trouvé les deux extraits équivalents à chaque manche."
      : tally.p === tally.n
        ? "Tes préférences se répartissent à égalité entre les deux modes de tournage."
        : "Tu as plus souvent préféré les extraits " + (tally.p > tally.n ? "avec" : "sans") + " prompteur.";
    byId("preference-summary").textContent = summary;
    if (webMode) {
      prepareEmail(score, total);
      if (endpoint) void saveResults();
      else byId("share-results").hidden = false;
    }
    if (moveFocus) byId("results-title").focus();
  }

  byId("sound").addEventListener("click", () => {
    sound = !sound;
    byId("sound").setAttribute("aria-pressed", String(sound));
    byId("sound").textContent = "Son du jeu " + (sound ? "activé" : "coupé");
  });
  videos.forEach((video,index) => {
    video.addEventListener("play", () => videos[1 - index].pause());
  });
  byId("start").addEventListener("click", () => {
    try { getAudio(); } catch { /* Sound is optional. */ }
    renderRound();
  });
  byId("back").addEventListener("click", () => { step--; renderQuestion(); });
  byId("next").addEventListener("click", () => {
    if (step === 1 || draft[steps[step].id]) {
      if (step === 2) submitRound();
      else { step++; renderQuestion(); }
      return;
    }
    byId("question-error").textContent = "Choisis une réponse pour continuer.";
    byId("question-error").hidden = false;
  });
  byId("advance").addEventListener("click", () => {
    if (state.responses.length === rounds.length) { showResults(); return; }
    round++;
    step = 0;
    draft = {};
    renderRound();
  });
  byId("collection-retry").addEventListener("click", saveResults);
  byId("copy-results").addEventListener("click", async () => {
    const field = byId("result-text");
    const status = byId("share-status");
    byId("copy-fallback").hidden = false;
    status.hidden = false;
    try {
      await navigator.clipboard.writeText(field.value);
      status.textContent = "Réponses copiées. Colle-les dans ton e-mail.";
    } catch {
      field.focus();
      field.select();
      status.textContent = "Copie le texte sélectionné et colle-le dans ton e-mail.";
    }
  });
  byId("finish").addEventListener("click", () => {
    try {
      session.close();
      setLmsError(null);
      byId("finish").hidden = true;
      byId("exit-status").textContent = session.preview
        ? "L’aperçu est terminé. Tu peux fermer cet onglet."
        : "Tes réponses sont enregistrées. Tu peux revenir dans Reach.";
      byId("exit-status").hidden = false;
      if (!session.preview && window.opener) window.close();
    } catch (error) {
      setLmsError(error);
    }
  });

  try {
    session = webMode ? openWebSession() : window.openDefiSession();
    byId("demo").hidden = !session.preview;
    byId("web-intro").hidden = !webMode;
    byId("web-intro").textContent = endpoint
      ? "Tes réponses seront transmises à l’équipe pédagogique au bilan, sans te demander ton nom ni ton e-mail."
      : "À la fin, tu pourras transmettre tes réponses par e-mail à l’équipe pédagogique.";
    byId("finish").hidden = webMode;
    const previous = session.read();
    if (previous) {
      const resume = JSON.parse(previous);
      if (resume.version !== 1 || !Array.isArray(resume.responses) ||
          resume.responses.length > rounds.length) throw new Error("Cette session ne peut pas être reprise.");
      state.responses = resume.responses;
      if (endpoint) {
        state.attemptId = resume.attemptId || crypto.randomUUID();
        state.reported = resume.reported === true;
        session.save([], state);
      }
      if (state.responses.length === rounds.length) showResults(false);
      else if (state.responses.length > 0) {
        round = state.responses.length;
        byId("start").textContent = "Reprendre à la manche " + (round + 1);
      }
    } else if (endpoint) state.attemptId = crypto.randomUUID();
    if (!webMode) {
      window.addEventListener("pagehide", event => {
        if (!event.persisted) {
          try { session.close(); } catch { /* The last submitted round was already committed. */ }
        }
      });
    }
  } catch (error) {
    setLmsError(error);
    byId("start").disabled = true;
  }
})();
