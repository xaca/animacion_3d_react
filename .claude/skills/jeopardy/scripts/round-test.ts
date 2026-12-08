// Jeopardy self-check. Run from the repo root with:  npm run test:jeopardy
//
// 1. Question content (offline): every topic has 5 categories x 5 levels x 2+ questions,
//    each with 3 wrong options, all different from the answer.
// Runs on the Firebase emulators (npm run test:jeopardy seeds them first), signed in as a fake admin.
// 2. Question collection (Firestore): every topic is seeded.
// 3. Live round (Firestore): creates a throwaway room, plays it with 6 fake players, deletes it.
//    Checks: setup blocks joins until openRoom, host sets team count / max size / start countdown / new names,
//    full-team rule, Start runs the countdown, empty teams dropped at start, no joining or team switching
//    once the game started (loose players wait for the next game),
//    board built from the topic, reading time before the options, every team answers once (first teammate
//    counts), points for every correct team given once at the reveal, reveal locks answers.
//
// Exits with code 1 if any check fails.

import { collection, deleteDoc, doc, getDoc, getDocs, query, setDoc, where } from "firebase/firestore";
import { db } from "../../../../src/lib/firebase";
import { VALUES } from "../../../../src/Jeopardy/questions";
import { TOPIC_CONTENT } from "../../../../src/Jeopardy/content";
import { buildBoardFrom } from "../../../../src/Jeopardy/questionService";
import { GROUPS, TOPICS } from "../../../../src/Jeopardy/topics";
import {
    MAX_TAGLINE_CHARS,
    analyzeTopicContent,
    analyzeTopicMeta,
    diagnoseJsonError,
    smartTrim,
    stripJsonFences,
    validateTopic,
} from "../../../../src/Jeopardy/contentValidation";
import { customTopicId, explainFirebaseError } from "../../../../src/Jeopardy/multiplayer/customTopics";
import { customGroupId, deleteCustomGroup, resolveGroupId, saveCustomGroup } from "../../../../src/Jeopardy/multiplayer/customGroups";
import { rankTeams } from "../../../../src/Jeopardy/teams";
import * as rs from "../../../../src/Jeopardy/multiplayer/roomService";
import { splitClass } from "../../../../src/Jeopardy/multiplayer/teamMath";
import { startReporting } from "../../../../src/Jeopardy/multiplayer/debugReports";
import { refreshSession } from "../../../../src/Jeopardy/account/session";
import { currentUid, makeAdmin, signInAs } from "../../../../scripts/test-auth";

let failures = 0;
function check(ok: boolean, label: string) {
    console.log(`${ok ? "PASS" : "FAIL"}  ${label}`);
    if (!ok) failures++;
}

const words = (s: string) => s.trim().split(/\s+/).length;

// Same rule as the seed script: the correct answer must not be a length giveaway
function lengthGiveaway(answer: string, wrong: string[]): string | null {
    const aw = words(answer);
    const ac = answer.length;
    const ww = wrong.map(words);
    const wc = wrong.map((w) => w.length);
    if (ww.every((n) => aw > n) && ac > 1.5 * Math.max(...wc)) return "longest";
    if (ww.every((n) => aw < n) && 1.5 * ac < Math.min(...wc)) return "shortest";
    return null;
}

// ----- 1. Question content ---------------------------------------------------

for (const topic of TOPIC_CONTENT) {
    const categories = Object.entries(topic.categories);
    check(categories.length === 5, `${topic.id}: has 5 categories`);
    check(TOPICS.some((t) => t.id === topic.id), `${topic.id}: listed in topics.ts`);
    for (const [category, levels] of categories) {
        check(levels.length === VALUES.length, `${topic.id} / ${category}: has ${VALUES.length} difficulty levels`);
        levels.forEach((questions, level) => {
            check(questions.length >= 2, `${topic.id} / ${category} level ${level + 1}: has at least 2 questions`);
            for (const q of questions) {
                const options = [q.answer, ...q.wrong].map((o) => o.trim().toLowerCase());
                const ok = q.wrong.length === 3 && new Set(options).size === 4;
                if (!ok) check(false, `${topic.id} / ${category}: "${q.question}" needs 3 unique wrong options`);
                const g = lengthGiveaway(q.answer, q.wrong);
                if (g) check(false, `${topic.id} / ${category}: "${q.question}" answer is clearly the ${g} option`);
            }
        });
    }
}
console.log(`Content: ${TOPIC_CONTENT.flatMap((t) => Object.values(t.categories)).flat(2).length} questions checked`);

// Short boards keep the difficulty spread (pure check on buildBoardFrom)
{
    const docs = Object.entries(TOPIC_CONTENT[0].categories).flatMap(([category, levels]) =>
        levels.flatMap((qs, i) => qs.map((q) => ({ topic: "t", category, level: i + 1, question: q.question, answer: q.answer, wrong: q.wrong })))
    );
    const b3 = buildBoardFrom(docs, 3);
    check(
        b3.length === 3 && b3.every((c) => c.tiles.length === 3) && b3[0].tiles.map((t) => t.value).join(",") === "200,600,1000",
        "3×3 board: 3 categories × levels 1/3/5 (200, 600, 1000)"
    );
    const b4 = buildBoardFrom(docs, 4);
    check(b4.length === 4 && b4[0].tiles.map((t) => t.value).join(",") === "200,400,800,1000", "4×4 board: values 200/400/800/1000");
    const b2 = buildBoardFrom(docs, 2);
    check(b2.length === 2 && b2[0].tiles.map((t) => t.value).join(",") === "200,1000", "2×2 board: one easy, one decider (200, 1000)");
    const b1 = buildBoardFrom(docs, 1);
    check(b1.length === 1 && b1[0].tiles.length === 1 && b1[0].tiles[0].value === 600, "1×1 board: a single 600 question");
}

// Class calculator (setup step 4)
const split = (n: number, per: number) => {
    const s = splitClass(n, per);
    return `${s.teams}x${s.maxTeamSize}${s.bonusTeams > 0 ? `+${s.bonusTeams}` : ""}${s.tooMany ? "!" : ""}`;
};
check(split(17, 2) === "8x2+1", `17 students, 2 per team -> 8 teams of 2, one gets a +1 spot (${split(17, 2)})`);
check(split(23, 3) === "7x3+2", `23 students, 3 per team -> 7 teams of 3, two get +1 (${split(23, 3)})`);
check(split(5, 3) === "2x3", `5 students -> 2 teams of 3 with an empty spot, never a team of 5 (${split(5, 3)})`);
check(split(70, 3) === "10x6+10", `70 students -> capped at 10 teams, size grows to fit exactly (${split(70, 3)})`);
check(split(100, 2) === "10x6+10!", `100 students -> maxed out with a warning (${split(100, 2)})`);
check(split(NaN, 3) === "1x3", `bad input stays valid (${split(NaN, 3)})`);

// Which copy of the room a device keeps (useRoom): newest rev wins, a late push never rewinds
{
    const r = (rev?: number) => ({ rev }) as rs.Room;
    check(rs.acceptCopy(r(3), r(4), "push") && !rs.acceptCopy(r(4), r(3), "push"), "a newer rev replaces an older one, never the reverse");
    check(!rs.acceptCopy(r(4), r(4), "push"), "the same rev arriving late by push is ignored");
    check(rs.acceptCopy(r(4), r(5), "check") && rs.acceptCopy(r(4), r(5), "own write"), "own writes and server checks count like the push");
    check(rs.acceptCopy(r(), r(), "push") && !rs.acceptCopy(r(), r(), "check"), "rooms without rev follow the push, as before");
    check(rs.acceptCopy(r(4), null, "push") && !rs.acceptCopy(r(4), null, "own write"), "only the push or a check can say the room is gone");
}

// Uploader validation & diagnostics (1:1 parity with firestore.rules)
{
    const seededErrs = TOPIC_CONTENT.flatMap((t) => validateTopic(t, t.id));
    check(seededErrs.length === 0, `validateTopic passes every built-in topic (${seededErrs.length} errors)`);

    const longTagline = "a".repeat(124);
    const metaIssues = analyzeTopicMeta({ name: "UPB Medellín y Carreras Tech", tagline: longTagline, group: "coding", rawGroup: "university" }, GROUPS);
    check(metaIssues.some((i) => i.field === "tagline" && i.severity === "error"), "analyzeTopicMeta flags tagline > 120 chars as error");
    check(metaIssues.some((i) => i.field === "group" && i.severity === "warning"), "analyzeTopicMeta warns on unknown group from JSON");
    check(smartTrim("Historia y programas de ingeniería de software, diseño, entretenimiento digital y carreras tecnológicas en UPB Medellín hoy", MAX_TAGLINE_CHARS).length <= MAX_TAGLINE_CHARS, "smartTrim cuts long taglines cleanly within 120 chars");

    const longCatTopic = {
        categories: {
            ["Categoría extremadamente larga que excede el límite de sesenta caracteres"]: TOPIC_CONTENT[0].categories[Object.keys(TOPIC_CONTENT[0].categories)[0]],
            ...Object.fromEntries(Object.entries(TOPIC_CONTENT[0].categories).slice(1)),
        },
    };
    check(analyzeTopicContent(longCatTopic).some((i) => i.field === "category" && i.severity === "error"), "analyzeTopicContent flags category names > 60 chars");

    const fenced = "```json\n{\"name\":\"Test\"}\n```";
    check(stripJsonFences(fenced) === "{\"name\":\"Test\"}", "stripJsonFences unwraps markdown json blocks");
    check(diagnoseJsonError(fenced, new SyntaxError("Unexpected token `")).tip?.includes("Quitar marcas") === true, "diagnoseJsonError explains markdown json fences");
    check(diagnoseJsonError('{"a": 1,}', new SyntaxError("Expected double-quoted property name at position 8")).tip?.includes("coma sobrante") === true, "diagnoseJsonError catches trailing commas");

    check(customTopicId("custom-UPB Medellín!") === "custom-upb-medellin", "customTopicId sanitizes custom- prefixed IDs");
    check(customTopicId("!!!") === "custom-tema", "customTopicId falls back safely on empty slug");

    const exp = explainFirebaseError({ code: "permission-denied", message: "Missing or insufficient permissions." }, { tagline: longTagline });
    check(exp.code === "permission-denied" && exp.cause.includes("124"), "explainFirebaseError pinpoints permission-denied causes");

    check(customGroupId("Universidad UPB Medellín 2026 Extra") === "custom-universidad-upb-medelli" && customGroupId("Universidad UPB Medellín 2026 Extra").length <= 30, "customGroupId stays within 30 chars");
    check(resolveGroupId("university", [...GROUPS, { id: "custom-university", name: "🎓 University" }]) === "custom-university", "resolveGroupId matches custom-<slug> from raw JSON group");
}

// ----- 2. Seeded collection --------------------------------------------------

for (const topic of TOPICS) {
    const snap = await getDocs(query(collection(db, "questions"), where("topic", "==", topic.id)));
    check(snap.size >= 50, `Firestore has ${topic.id} questions (${snap.size})`);
}

// Host actions need a teacher account (firestore.rules): sign in as an emulator admin
await signInAs("round-test-admin", "round-test@test.edu", "Round Test");
await makeAdmin(currentUid());
await refreshSession();

// ----- 3. Live round ---------------------------------------------------------

const read = async (code: string) => (await getDoc(doc(db, "rooms", code))).data() as rs.Room;
const scores = (room: rs.Room) => room.teams.map((t) => t.score).join(",");
const names = (room: rs.Room) => room.teams.map((t) => t.name);
const unique = (items: string[]) => new Set(items).size === items.length;

const code = await rs.createRoom();
console.log(`Room ${code} created`);
try {
    // Setup: 3 random teams by default, nobody can join yet, new names keep the ids, count can grow
    let room = await read(code);
    check(room.status === "setup", "fresh room starts in setup");
    check(room.version === rs.APP_VERSION, `room stores the build version (${room.version})`);
    check(room.teams.length === 3 && room.maxTeamSize === 3 && room.startSeconds === 30, "fresh room has 3 teams, max 3 per team, 30 s start countdown");
    check(rs.boardSizeOf(room) === 5 && rs.gameMinutesOf(room) === 0, "fresh room: 5×5 board, no time limit");
    await rs.setStartSeconds(code, 10);
    const rejected = await rs.joinRoom(code, "Zed").then(
        () => false,
        (e) => e instanceof Error && e.message === rs.ROOM_NOT_OPEN
    );
    check(rejected, "joining is rejected while the host is in setup");
    check(unique(names(room)) && room.teams.every((t) => t.color), `teams have unique names and a color (${names(room).join(", ")})`);
    const before = room.teams;
    await rs.rerollTeamNames(code);
    room = await read(code);
    check(
        room.teams.every((t, i) => t.id === before[i].id && t.name !== before[i].name) && unique(names(room)),
        `new names keep the ids (${names(room).join(", ")})`
    );
    await rs.setTeamCount(code, 4);
    room = await read(code);
    check(room.teams.length === 4 && unique(names(room)), "team count raised to 4 with unique names");
    // The class calculator applies leftovers as +1 spots on the first teams
    await rs.applySettings(code, { bonusTeams: 2 });
    room = await read(code);
    check(
        room.teams.filter((t) => t.bonus === 1).length === 2 && room.teams[0].bonus === 1 && room.teams[3].bonus === undefined,
        "applySettings gives the first N teams a +1 spot"
    );
    await rs.applySettings(code, { bonusTeams: 0 });
    room = await read(code);
    check(room.teams.every((t) => t.bonus === undefined), "bonusTeams 0 clears every +1 spot");
    const [alpha, beta, gamma, delta] = room.teams.map((t) => t.id);
    await rs.openRoom(code);
    room = await read(code);
    check(room.status === "lobby", "openRoom moves the room to the lobby");

    // Players: Ana, Dan, Eve -> alpha (Fay bounces: full), Ben -> beta, Cam -> gamma
    const ana = await rs.joinRoom(code, "Ana");
    const ben = await rs.joinRoom(code, "Ben");
    const cam = await rs.joinRoom(code, "Cam");
    const dan = await rs.joinRoom(code, "Dan");
    const eve = await rs.joinRoom(code, "Eve");
    const fay = await rs.joinRoom(code, "Fay");
    for (const p of [ana, dan, eve, fay]) await rs.chooseTeam(code, p.id, alpha);
    await rs.chooseTeam(code, ben.id, beta);
    await rs.chooseTeam(code, cam.id, gamma);

    room = await read(code);
    check(room.players[fay.id].team === null, "a full team cannot be joined");
    check(rs.startProblem(room) === null, "Start is available with 2+ teams with players");
    check(rs.startProblem({ ...room, teams: room.teams.filter((t) => t.id === beta) }) === null, "one team with one player can start (min 1)");

    // "+1 slot": one team may hold an extra player; removing the slot blocks Start again
    await rs.setTeamBonus(code, alpha, 1);
    await rs.chooseTeam(code, fay.id, alpha);
    room = await read(code);
    check(room.players[fay.id].team === alpha, "a +1 slot lets a 4th player join a team of max 3");
    await rs.setTeamBonus(code, alpha, 0);
    room = await read(code);
    check(rs.startProblem(room) !== null, "removing the slot blocks Start while the team is over its spots");
    await rs.setTeamBonus(code, alpha, 1);
    room = await read(code);
    check(rs.startProblem(room) === null && room.teams.find((t) => t.id === alpha)?.bonus === 1, "the slot restores Start");
    // Fay stays on alpha (4/3+1) so delta is still the emptiest team for the bot check below

    // Test players: a bot joins the emptiest team (delta, 0 players); removeBots removes only bots
    await rs.addBot(code);
    room = await read(code);
    const bots = Object.values(room.players).filter((p) => p.bot);
    check(bots.length === 1 && bots[0].team === delta && bots[0].name.includes("Bot"), "addBot puts a test player on the emptiest team");
    await rs.removeBots(code);
    room = await read(code);
    check(!Object.values(room.players).some((p) => p.bot) && Object.keys(room.players).length === 6, "removeBots removes only the test players");

    await rs.setMaxTeamSize(code, 2);
    room = await read(code);
    check(rs.startProblem(room) !== null, "lowering the max below a team's size blocks start");
    await rs.setMaxTeamSize(code, 3);

    await rs.chooseTeam(code, fay.id, delta);
    await rs.chooseTeam(code, fay.id, gamma);
    room = await read(code);
    check(room.players[fay.id].team === gamma, "switching teams moves the player");

    await rs.chooseTeam(code, fay.id, delta);
    await rs.setTeamCount(code, 3);
    room = await read(code);
    check(room.teams.length === 3 && room.players[fay.id].team === null, "lowering the count unassigns the removed team's players");
    // 4 teams again; the 4th stays empty and Fay stays without a team until the game starts
    await rs.setTeamCount(code, 4);
    room = await read(code);
    const delta2 = room.teams[3].id;

    await rs.startCountdown(code);
    room = await read(code);
    const left = room.startsAt === null ? 0 : room.startsAt - Date.now();
    check(left > 5000 && left <= 10000, `Start runs the configured 10 s countdown (${Math.round(left / 1000)} s left)`);
    await rs.cancelCountdown(code);
    room = await read(code);
    check(room.startsAt === null, "the host can cancel the countdown");
    await rs.startCountdown(code);
    await rs.setGameMinutes(code, 10);
    await rs.startGame(code);

    room = await read(code);
    check(room.status === "board" && room.startsAt === null, "game started and the countdown cleared");
    check(room.gameEndsAt != null && room.gameEndsAt > Date.now() + 9 * 60_000, "a 10 min limit sets the game's end time");
    check(room.teams.length === 3 && !room.teams.some((t) => t.id === delta2), "the empty team was eliminated");
    check(room.players[fay.id].team === null, "a player without a team stays in the room");
    // Teams are fixed once the game starts: no picking, no switching, no new players
    await rs.chooseTeam(code, fay.id, gamma);
    await rs.chooseTeam(code, ana.id, beta);
    room = await read(code);
    check(room.players[fay.id].team === null, "a loose player can't pick a team mid-game (waits for the next game)");
    check(room.players[ana.id].team === alpha, "a player can't switch teams mid-game");
    const lateJoin = await rs.joinRoom(code, "Zoe").then(
        () => "joined",
        (e) => (e instanceof Error ? e.message : String(e))
    );
    check(lateJoin === rs.GAME_IN_PROGRESS, `joining mid-game is rejected (${lateJoin})`);

    check(room.board.length === 5, `board has 5 categories (got ${room.board.length})`);
    check(room.board.every((c) => c.tiles.length === VALUES.length), "every category has 5 tiles");
    check(rs.tilesLeft(room) === 25, "25 tiles to play at the start");

    // Teams now: alpha (Ana, Dan, Eve), beta (Ben), gamma (Cam); Fay waits without a team.
    // Round 1 (reading time): options hidden and answers rejected until the host's showOptions;
    // then Ana (alpha) and Ben (beta) answer correctly at the same moment, Cam (gamma) wrong
    await rs.setReadSeconds(code, 10);
    await rs.openTile(code, 0, 1);
    room = await read(code);
    check(
        room.optionsAt === null && room.questionEndsAt === null && room.readEndsAt !== null && room.readEndsAt > Date.now(),
        "openTile starts the reading time with the options hidden and no answer timer"
    );
    check(!rs.isLastTile(room), "the first question is not the last");
    const tile = rs.activeTileOf(room)!;
    const wrong = tile.options.find((o) => o !== tile.answer)!;
    await rs.answer(code, ana.id, tile.answer); // too early
    room = await read(code);
    check(room.answers.length === 0, "answers during the reading time are ignored");
    await rs.showOptions(code);
    room = await read(code);
    check(
        rs.optionsVisible(room) && room.optionsAt !== null && room.questionEndsAt === room.optionsAt + room.timerSeconds * 1000,
        "showOptions reveals the options and starts the answer timer"
    );
    await Promise.all([rs.answer(code, ana.id, tile.answer), rs.answer(code, ben.id, tile.answer), rs.answer(code, cam.id, wrong)]);
    await rs.answer(code, dan.id, wrong); // alpha already answered through Ana
    room = await read(code);
    check(room.answers.length === 3, `one answer per team, all teams can answer (got ${room.answers.length})`);
    check(room.answers.find((a) => a.team === alpha)?.playerId === ana.id, "the first teammate's answer counts for the team");
    check(scores(room) === "0,0,0", "no points before the reveal");
    check(rs.allTeamsAnswered(room), "allTeamsAnswered once every team with players answered");
    // Timer and "all answered" can both fire the reveal: points must be given once
    await Promise.all([rs.revealAnswer(code), rs.revealAnswer(code)]);
    room = await read(code);
    const expected = room.teams.map((t) => (t.id === alpha || t.id === beta ? tile.value : 0)).join(",");
    check(room.revealed && scores(room) === expected, `both correct teams scored ${tile.value} exactly once, the wrong one 0 (scores ${scores(room)})`);
    // Podium tie-breaker: correct teams get scoredSeq in answer order, so equal totals
    // never share a podium step (strict rankTeams)
    {
        const answerOrder = room.answers.filter((a) => a.correct).map((a) => a.team);
        const seqOf = (id: string) => room.teams.find((t) => t.id === id)?.scoredSeq;
        const seqs = answerOrder.map(seqOf);
        check(
            seqs.every((s) => typeof s === "number") && (seqs[0] as number) < (seqs[1] as number),
            `correct teams carry scoredSeq in answer order for the podium tie-break (${seqs.join(",")})`
        );
        check(
            room.teams.find((t) => t.id === gamma)?.scoredSeq === undefined,
            "a team that didn't score carries no scoredSeq"
        );
    }

    // Next question clears the answers
    await rs.closeTile(code);
    room = await read(code);
    check(room.status === "board" && room.answers.length === 0, "Next question returns to the board with no answers");
    check(rs.tilesLeft(room) === 24, "a closed tile is consumed");

    // Round 2 (reading time 0): options at once; only Ben answers (wrong); a late answer after the reveal is ignored
    await rs.setReadSeconds(code, 0);
    await rs.openTile(code, 1, 0);
    room = await read(code);
    check(rs.optionsVisible(room), "reading time 0 shows the options at once");
    const tile2 = rs.activeTileOf(room)!;
    const wrong2 = tile2.options.find((o) => o !== tile2.answer)!;
    await rs.answer(code, ben.id, wrong2);
    room = await read(code);
    check(!rs.allTeamsAnswered(room) && rs.answerProgress(room).answered === 1, "progress counts 1 of 3 teams");
    await rs.revealAnswer(code);
    await rs.answer(code, ana.id, tile2.answer); // too late: the host closed the question
    room = await read(code);
    check(room.answers.length === 1, "answers after the reveal are ignored");
    check(scores(room) === expected, "wrong and missing answers cost no points");
    await rs.closeTile(code);

    // A player without a team (Fay, waiting for the next game) can't answer
    await rs.openTile(code, 2, 0);
    room = await read(code);
    const tile3 = rs.activeTileOf(room)!;
    await rs.answer(code, fay.id, tile3.answer);
    room = await read(code);
    check(room.answers.length === 0, "a player without a team can't answer");
    await rs.closeTile(code);

    // Mid-game leavers: a team vanishes with its last member; no teams left -> game over
    await rs.leaveRoom(code, ben.id);
    room = await read(code);
    check(
        room.teams.length === 2 && !room.teams.some((t) => t.id === beta) && scores(room) === "400,0",
        `beta vanished when its last member left; other scores kept (${scores(room)})`
    );
    for (const p of [ana, dan, eve]) await rs.leaveRoom(code, p.id);
    room = await read(code);
    check(room.status === "board" && room.teams.length === 1, "the game continues while one team still has players");
    const rejoin = await rs.joinRoom(code, "Ana").then(
        () => "joined",
        (e) => (e instanceof Error ? e.message : String(e))
    );
    check(rejoin === rs.GAME_IN_PROGRESS, "a player who left can't come back mid-game");
    await rs.leaveRoom(code, cam.id);
    room = await read(code);
    check(
        room.status === "end" && room.teams.length === 0 && room.players[fay.id] !== undefined,
        "all teams gone -> game over (a teamless player doesn't keep it alive)"
    );

    // Old-rooms cleanup: lists strays (never the kept room), deletes only the given codes
    const code2 = await rs.createRoom();
    const olds = await rs.listOldRooms(code);
    const stray = olds.find((r) => r.code === code2);
    check(stray !== undefined && olds.every((r) => r.code !== code), "listOldRooms sees the stray room and skips the current one");
    check(typeof stray?.createdAt === "number" && stray.createdAt > Date.now() - 60_000, "new rooms store createdAt");
    await rs.cleanRooms([code2]);
    room = await read(code);
    check(room.status === "end" && (await rs.listOldRooms(code)).every((r) => r.code !== code2), "cleanRooms deletes only the listed rooms");
} catch (error) {
    check(false, `round crashed: ${error}`);
} finally {
    await rs.deleteRoom(code);
    console.log(`Room ${code} deleted`);
}

// ----- 4. Setup + next game --------------------------------------------------
// applySettings writes several settings at once and ignores invalid values; newGame takes
// a finished room back to setup with the same players on the same teams.

const code2 = await rs.createRoom();
console.log(`Room ${code2} created`);
try {
    await rs.applySettings(code2, { topic: "java", readSeconds: 5, timerSeconds: 30, startSeconds: 10, teamCount: 4, maxTeamSize: 2 });
    let room = await read(code2);
    check(
        room.topic === "java" && room.readSeconds === 5 && room.timerSeconds === 30 && room.startSeconds === 10 && room.teams.length === 4 && room.maxTeamSize === 2,
        "applySettings sets topic, times, team count and max in one write"
    );
    await rs.applySettings(code2, { topic: "no-such-topic", timerSeconds: 7, teamCount: 99 });
    room = await read(code2);
    check(room.topic === "java" && room.timerSeconds === 30 && room.teams.length === 4, "applySettings ignores unknown topics and values outside the choices");

    await rs.openRoom(code2);
    const p1 = await rs.joinRoom(code2, "Pia");
    const p2 = await rs.joinRoom(code2, "Raul");
    const [t1, t2] = room.teams.map((t) => t.id);
    await rs.chooseTeam(code2, p1.id, t1);
    await rs.chooseTeam(code2, p2.id, t2);
    await rs.newGame(code2);
    room = await read(code2);
    check(room.status === "lobby", "newGame is ignored before a game started");

    await rs.startGame(code2);
    await rs.openTile(code2, 0, 0);
    room = await read(code2);
    await rs.showOptions(code2);
    await rs.answer(code2, p1.id, rs.activeTileOf(room)!.answer);
    await rs.revealAnswer(code2);
    await rs.closeTile(code2);
    await rs.endGame(code2);
    // Podium: still no joining and no switching teams
    room = await read(code2);
    const podiumJoin = await rs.joinRoom(code2, "Tom").then(
        () => "joined",
        (e) => (e instanceof Error ? e.message : String(e))
    );
    await rs.chooseTeam(code2, p2.id, t1);
    room = await read(code2);
    check(room.status === "end" && podiumJoin === rs.GAME_IN_PROGRESS, "joining on the podium is rejected");
    check(room.players[p2.id]?.team === t2, "switching teams on the podium is ignored");
    await rs.newGame(code2);
    room = await read(code2);
    check(room.status === "setup" && room.board.length === 0 && room.activeTile === null, "newGame goes back to setup with no board");
    check(room.teams.length === 2 && room.teams.every((t) => t.score === 0), "newGame keeps the teams that played, scores reset");
    check(room.players[p1.id]?.team === t1 && room.players[p2.id]?.team === t2, "newGame keeps the players on their teams");
    await rs.chooseTeam(code2, p2.id, t1);
    room = await read(code2);
    check(room.players[p2.id]?.team === t2, "switching teams during setup is ignored (teams open with the room)");
    await rs.openRoom(code2);
    room = await read(code2);
    check(room.status === "lobby" && rs.startProblem(room) === null, "after newGame the room reopens ready to start");
    // The next game's waiting room is "the beginning" again: joins and switches reopen
    const p3 = await rs.joinRoom(code2, "Tom");
    await rs.chooseTeam(code2, p2.id, t1);
    room = await read(code2);
    check(room.players[p3.id] !== undefined && room.players[p2.id]?.team === t1, "the next game's lobby lets new players join and players switch teams");
    await rs.chooseTeam(code2, p2.id, t2);
    await rs.leaveRoom(code2, p3.id);

    // rev: +1 per real write, none for a no-op; own writes reach this tab right away
    const seen: string[] = [];
    const stopLocal = rs.subscribeRoomUpdates(code2, (r, source) => seen.push(`${source}:${r?.rev}`));
    const revBefore = rs.revOf(await read(code2));
    await rs.setReadSeconds(code2, 15);
    const revAfter = rs.revOf(await read(code2));
    await rs.openRoom(code2); // already in the lobby: no change, no write
    const revNoop = rs.revOf(await read(code2));
    stopLocal();
    check(revAfter === revBefore + 1 && revNoop === revAfter, `rev grows by 1 per write and not on a no-op (${revBefore} → ${revAfter} → ${revNoop})`);
    check(seen[0] === `own write:${revAfter}` && seen[1] === `check:${revAfter}`, `this tab gets its own write at once (${seen.join(", ")})`);
    const fresh = await rs.fetchRoom(code2);
    check(fresh?.readSeconds === 15 && rs.revOf(fresh) === revAfter, "fetchRoom sees the latest write");

    // Teacher's debug switch: phones report to rooms/{code}/debug (needs the latest rules)
    check(room.debug === undefined, "a new room has no debug field (debug off)");
    try {
        await rs.setRoomDebug(code2, true);
        room = await read(code2);
        check(room.debug === true, "setRoomDebug turns the room's debug switch on");
        const stop = startReporting(code2, p1.id, () => ({ name: "Pia", team: "test" }), rs.APP_VERSION);
        await new Promise((r) => setTimeout(r, 1500));
        stop();
        const reports = await getDocs(collection(db, "rooms", code2, "debug"));
        check(reports.size === 1 && reports.docs[0].id === p1.id, "a phone's debug report is written under the room");
        await rs.startGame(code2);
        await rs.newGame(code2);
        room = await read(code2);
        check(room.debug === true && room.status === "setup", "newGame keeps the debug switch");
        await rs.setRoomDebug(code2, false);
        room = await read(code2);
        const left = await getDocs(collection(db, "rooms", code2, "debug"));
        check(room.debug === false && left.size === 0, "turning debug off clears the reports");
    } catch (error) {
        check(false, `debug switch failed (are the latest Firestore rules deployed?): ${error}`);
    }
} catch (error) {
    check(false, `next-game round crashed: ${error}`);
} finally {
    await rs.deleteRoom(code2);
    console.log(`Room ${code2} deleted`);
}

// ----- 5. Extras: optional game modes ------------------------------------------
// ⚡ first correct +50% · 🔥 3 in a row → correct worth ×2 · 💀 wrong = −half, floor 0 ·
// 🚀 strictly-last team +25%. Needs the latest firestore.rules (the `extras` key).

const code3 = await rs.createRoom();
console.log(`Room ${code3} created`);
try {
    let room = await read(code3);
    check(rs.activeExtras(room).length === 0, "a fresh room has no extras (classic game)");
    await rs.applySettings(code3, {
        topic: "java",
        readSeconds: 0,
        extras: { speedBonus: true, streak: true, penalty: true, comeback: true, powerUps: true, leaderTax: true, bogus: 1 } as rs.Extras,
    });
    room = await read(code3);
    check(rs.activeExtras(room).length === 6 && !("bogus" in rs.extrasOf(room)), "applySettings turns the extras on and drops unknown keys");

    await rs.openRoom(code3);
    const ana = await rs.joinRoom(code3, "Ana");
    const ben = await rs.joinRoom(code3, "Ben");
    const cam = await rs.joinRoom(code3, "Cam");
    room = await read(code3);
    const [ta, tb, tc] = room.teams.map((t) => t.id);
    await rs.chooseTeam(code3, ana.id, ta);
    await rs.chooseTeam(code3, ben.id, tb);
    await rs.chooseTeam(code3, cam.id, tc);
    await rs.startGame(code3);
    room = await read(code3);
    check(rs.activeExtras(room).length === 6, "startGame keeps the extras");

    const teamScore = (r: rs.Room, id: string) => r.teams.find((t) => t.id === id)!.score;
    const teamAnswer = (r: rs.Room, id: string) => r.answers.find((a) => a.team === id);

    // Q1: Ana first correct (⚡), Ben correct, Cam wrong at 0 points (💀 floors at 0)
    await rs.openTile(code3, 0, 1);
    room = await read(code3);
    const t1 = rs.activeTileOf(room)!;
    await rs.answer(code3, ana.id, t1.answer);
    await rs.answer(code3, ben.id, t1.answer);
    await rs.answer(code3, cam.id, t1.options.find((o) => o !== t1.answer)!);
    await rs.revealAnswer(code3);
    room = await read(code3);
    const fast1 = Math.round(t1.value / 2);
    check(teamScore(room, ta) === t1.value + fast1, `⚡ the first correct team gets +50% (${t1.value} + ${fast1})`);
    check(teamScore(room, tb) === t1.value, "the second correct team gets the plain value");
    check(teamScore(room, tc) === 0 && teamAnswer(room, tc)?.gained === 0, "💀 a wrong answer at 0 points stays at 0 (floor)");
    check(teamAnswer(room, ta)?.bonuses?.some((b) => b.includes("⚡")) === true, "the speed bonus is stamped on the answer");
    await rs.closeTile(code3);

    // Q2: Cam (strictly last at 0) first correct → ⚡ and 🚀 (+50% for the last) stack;
    // Ana (the leader) pays the 👑 tax; Ben wrong → 💀 −half
    await rs.openTile(code3, 0, 2);
    room = await read(code3);
    const t2 = rs.activeTileOf(room)!;
    await rs.answer(code3, cam.id, t2.answer);
    await rs.answer(code3, ana.id, t2.answer);
    await rs.answer(code3, ben.id, t2.options.find((o) => o !== t2.answer)!);
    await rs.revealAnswer(code3);
    room = await read(code3);
    const cGain = t2.value + Math.round(t2.value / 2) + Math.round(t2.value / 2);
    const bScore = t1.value - Math.floor(t2.value / 2);
    check(teamScore(room, tc) === cGain && teamAnswer(room, tc)?.bonuses?.some((b) => b.includes("🚀")) === true, `🚀 the strictly-last team adds +50% on top (+${cGain})`);
    check(teamScore(room, tb) === bScore && teamAnswer(room, tb)?.gained === -Math.floor(t2.value / 2), `💀 a wrong answer costs half the value (${bScore})`);
    check(teamAnswer(room, ta)?.gained === t2.value - Math.round(t2.value / 5) && teamAnswer(room, ta)?.bonuses?.some((b) => b.includes("👑")) === true, "👑 the leader keeps 80% of its gain");
    await rs.closeTile(code3);

    // Q3: only Ana answers (correct, streak 3); staying silent costs nothing even with 💀 on
    await rs.openTile(code3, 0, 0);
    room = await read(code3);
    const t3 = rs.activeTileOf(room)!;
    await rs.answer(code3, ana.id, t3.answer);
    await rs.revealAnswer(code3);
    room = await read(code3);
    check(room.teams.find((t) => t.id === ta)!.streak === 3, "three correct in a row set the streak to 3");
    check(teamScore(room, tb) === bScore && teamScore(room, tc) === cGain, "not answering never costs points");
    check(room.teams.find((t) => t.id === tc)!.streak === 0, "a missed question breaks the streak");
    await rs.closeTile(code3);

    // Q4: Ana is on fire → value ×2, speed bonus on top (and the 👑 tax if she leads).
    // Ben ends far behind → 🆘 rescue.
    await rs.openTile(code3, 0, 3);
    room = await read(code3);
    const t4 = rs.activeTileOf(room)!;
    const anaLeads = rs.placeOf(room, room.teams.find((t) => t.id === ta)!) === "leader";
    await rs.answer(code3, ana.id, t4.answer);
    await rs.revealAnswer(code3);
    room = await read(code3);
    const aAns = teamAnswer(room, ta);
    const fire4 = t4.value * 2 + Math.round(t4.value / 2);
    check(aAns?.gained === fire4 - (anaLeads ? Math.round(fire4 / 5) : 0), `🔥 on fire doubles the value before the bonuses (+${aAns?.gained})`);
    check(aAns?.bonuses?.some((b) => b.includes("🔥")) === true, "the streak label is stamped on the answer");
    const benRescued = room.teams.find((t) => t.id === tb)!;
    const gap4 = Math.max(...room.teams.map((t) => t.score)) - benRescued.score;
    check(gap4 >= rs.rescueGapOf(room) && rs.rescuedNow(room, benRescued), `🆘 a team ${gap4} behind (≥ ${rs.rescueGapOf(room)}) gets the rescue`);
    await rs.closeTile(code3);
    room = await read(code3);
    check(rs.playedCountOf(room) === 4, `closed questions drive the power-up recharge clock (${rs.playedCountOf(room)})`);
    check(!rs.rescuedNow(room, room.teams.find((t) => t.id === tb)!), "the 🆘 notice ends with its question");
    const aBefore = teamScore(room, ta);
    const bBefore = teamScore(room, tb);
    const cBefore = teamScore(room, tc);
    const order5 = rankTeams(room.teams).map((r) => r.team.id);
    check(order5.join() === [ta, tc, tb].join(), "places before Q5: Ana leads, Cam middle, Ben last");

    // Q5 (🃏, reading time on): Ben arms ✖2, a second power from his team is rejected; the
    // leader can't aim at anyone, nobody can aim at a team behind; Cam steals from Ana.
    // After showOptions nothing can be armed.
    await rs.setReadSeconds(code3, 10);
    await rs.openTile(code3, 1, 0);
    room = await read(code3);
    const t5 = rs.activeTileOf(room)!;
    await rs.activatePower(code3, ben.id, "double");
    await rs.activatePower(code3, ben.id, "shield"); // one power per team per question
    await rs.activatePower(code3, ana.id, "steal", tc); // the leader has nobody ahead
    await rs.activatePower(code3, cam.id, "steal", tb); // Ben is behind Cam
    await rs.activatePower(code3, cam.id, "steal"); // no target
    room = await read(code3);
    check(room.effects?.length === 1, "🏴‍☠️ needs a target ahead of the team (leader, behind and missing targets rejected)");
    await rs.activatePower(code3, cam.id, "steal", ta);
    room = await read(code3);
    check(room.effects?.length === 2 && rs.effectOf(room, tb)?.power === "double" && rs.effectOf(room, tc)?.target === ta, "one power per team per question; 🏴‍☠️ aims at the picked team");
    await rs.showOptions(code3);
    await rs.activatePower(code3, ana.id, "shield"); // too late: the options are out
    room = await read(code3);
    check(room.effects?.length === 2, "power-ups can only be armed during the reading time");
    await rs.answer(code3, ben.id, t5.answer);
    await rs.answer(code3, ana.id, t5.answer);
    await rs.answer(code3, cam.id, t5.answer);
    await rs.revealAnswer(code3);
    room = await read(code3);
    // Ben: value ×2 (✖2), first correct ⚡ +half, strictly last 🚀 +half
    const bGain = t5.value * 2 + Math.round(t5.value / 2) + Math.round(t5.value / 2);
    check(teamScore(room, tb) === bBefore + bGain && teamAnswer(room, tb)?.bonuses?.some((b) => b.includes("✖2")) === true, `✖2 doubles the value and stacks with ⚡ and 🚀 (+${bGain})`);
    // Cam (middle): value + half the value stolen from Ana
    const stolen = Math.floor(t5.value / 2);
    check(teamScore(room, tc) === cBefore + t5.value + stolen && teamAnswer(room, tc)?.bonuses?.some((b) => b.includes("🏴‍☠️")) === true, `🏴‍☠️ steals half the value from the picked team (+${stolen})`);
    // Ana: 🔥 ×2, 👑 −20%, robbed — all folded into one gained
    const aGain = t5.value * 2 - Math.round((t5.value * 2) / 5) - stolen;
    check(teamScore(room, ta) === aBefore + aGain && teamAnswer(room, ta)?.gained === aGain, `the robbed team's loss shows in its gained (${aGain})`);
    check(room.teams.find((t) => t.id === tb)?.powers?.double === 4, "a spent power is stamped with the question it was used on (no second 🆘)");
    await rs.closeTile(code3);
    const aScore6 = aBefore + aGain;
    // Recharge by place (playedCount 5): Ben (last, ✖2 used at 4) needs 1 more, Cam (middle, 🏴‍☠️ used at 4) 2 more
    room = await read(code3);
    check(
        rs.powerReadyIn(room, room.teams.find((t) => t.id === tb)!, "double") === 1 && rs.powerReadyIn(room, room.teams.find((t) => t.id === tc)!, "steal") === 2,
        "used powers recharge by place: last in 2 questions, middle in 3"
    );

    // Q6: Cam's 🧊 halves Ana's gain; Ana's 🎯 strikes 2 wrong options; Ben's 🛡️ cancels 💀
    await rs.openTile(code3, 1, 1);
    room = await read(code3);
    const t6 = rs.activeTileOf(room)!;
    const benScore6 = teamScore(room, tb);
    await rs.activatePower(code3, cam.id, "freeze", ta);
    await rs.activatePower(code3, ana.id, "fifty");
    await rs.activatePower(code3, ben.id, "shield");
    room = await read(code3);
    const fifty = rs.effectOf(room, ta);
    check(fifty?.removed?.length === 2 && fifty.removed.every((o) => o !== t6.answer && t6.options.includes(o)), "🎯 strikes exactly 2 wrong options, picked server-side for the whole team");
    await rs.showOptions(code3);
    await rs.answer(code3, ana.id, t6.answer);
    await rs.answer(code3, ben.id, t6.options.find((o) => o !== t6.answer)!);
    await rs.revealAnswer(code3);
    room = await read(code3);
    const fire6 = t6.value * 2 + Math.round(t6.value / 2); // 🔥 ×2 + ⚡ (Ana answered first)
    const taxed6 = fire6 - Math.round(fire6 / 5);
    const aGain6 = taxed6 - Math.floor(taxed6 / 2);
    check(teamScore(room, ta) === aScore6 + aGain6 && teamAnswer(room, ta)?.bonuses?.some((b) => b.includes("🧊")) === true, `🧊 halves the frozen team's gain (+${aGain6})`);
    check(teamScore(room, tb) === benScore6 && teamAnswer(room, tb)?.gained === 0 && teamAnswer(room, tb)?.bonuses?.some((b) => b === "🛡️") === true, "🛡️ cancels the wrong-answer penalty");
    // Cam fell RESCUE_GAP behind now: 🆘 brings its 🏴‍☠️ back early (only if the gap says so)
    const camGap = Math.max(...room.teams.map((t) => t.score)) - teamScore(room, tc);
    const camRescued = camGap >= rs.rescueGapOf(room);
    check(rs.rescuedNow(room, room.teams.find((t) => t.id === tc)!) === camRescued, `🆘 follows the gap after each question (Cam ${camGap} behind → ${camRescued ? "rescued" : "not yet"})`);
    await rs.closeTile(code3);

    room = await read(code3);
    const benTeam = room.teams.find((t) => t.id === tb)!;
    const camTeam = room.teams.find((t) => t.id === tc)!;
    check(rs.playedCountOf(room) === 6 && rs.powerReadyIn(room, benTeam, "double") === 0, "the last team's power recharges after 2 questions");
    check(rs.powerReadyIn(room, camTeam, "steal") === (camRescued ? 0 : 1), "the middle team's 🏴‍☠️ follows its 3-question recharge (or the 🆘)");
    await rs.openTile(code3, 2, 0);
    await rs.activatePower(code3, ben.id, "double");
    room = await read(code3);
    check(rs.effectOf(room, tb)?.power === "double", "the recharged power can be armed again");

    // Next game in the same room: extras stay, streaks, power-ups and the clock start clean
    await rs.newGame(code3);
    room = await read(code3);
    check(rs.activeExtras(room).length === 6, "newGame keeps the extras for the next game");
    check(room.teams.every((t) => t.streak === undefined && t.score === 0), "newGame clears scores and streaks");
    check(
        rs.playedCountOf(room) === 0 && room.effects?.length === 0 && room.teams.every((t) => t.powers === undefined && t.bestStreak === undefined && t.rescued === undefined),
        "newGame resets the power-ups and the recharge clock"
    );
} catch (error) {
    check(false, `extras round crashed (are the latest Firestore rules deployed?): ${error}`);
} finally {
    await rs.deleteRoom(code3);
    console.log(`Room ${code3} deleted`);
}

// ----- 6. Custom categories (custom_groups) CRUD & rules ---------------------

const testGroupId = `custom-test-${Date.now().toString(36).slice(-6)}`;
const testTopicId = `custom-grp-t-${Date.now().toString(36).slice(-6)}`;
try {
    // Rules reject non-custom IDs and oversized names (> 30 chars)
    const badIdRejected = await setDoc(doc(db, "custom_groups", "illegal-cat"), {
        id: "illegal-cat",
        emoji: "🧪",
        name: "Illegal",
        createdAt: Date.now(),
    }).then(
        () => false,
        () => true
    );
    check(badIdRejected, "firestore.rules rejects custom_groups writes without custom- prefix");

    const badNameRejected = await setDoc(doc(db, "custom_groups", testGroupId), {
        id: testGroupId,
        emoji: "🧪",
        name: "A".repeat(31),
        createdAt: Date.now(),
    }).then(
        () => false,
        () => true
    );
    check(badNameRejected, "firestore.rules rejects custom_groups with name > 30 chars");

    // Create, update, and delete with topic reassignment
    const created = await saveCustomGroup({ id: testGroupId, emoji: "🎓", name: "Test Uni" });
    const snap1 = await getDoc(doc(db, "custom_groups", testGroupId));
    check(snap1.exists() && snap1.data()?.name === "Test Uni" && created.id === testGroupId, "saveCustomGroup creates custom_groups doc");

    await saveCustomGroup({ id: testGroupId, emoji: "🏛️", name: "Test UPB" });
    const snap2 = await getDoc(doc(db, "custom_groups", testGroupId));
    check(snap2.data()?.emoji === "🏛️" && snap2.data()?.name === "Test UPB", "saveCustomGroup updates emoji and name in place");

    // Create a throwaway topic in that group, then delete the group and verify reassignment
    await setDoc(doc(db, "custom_topics", testTopicId), {
        id: testTopicId,
        name: "Throwaway Topic",
        tagline: "Reassign check",
        group: testGroupId,
        isNew: false,
        createdAt: Date.now(),
        ownerUid: currentUid(),
        status: "approved",
    });
    const { reassigned } = await deleteCustomGroup(testGroupId, "coding");
    const groupGone = !(await getDoc(doc(db, "custom_groups", testGroupId))).exists();
    const movedTopic = (await getDoc(doc(db, "custom_topics", testTopicId))).data();
    check(groupGone && reassigned === 1 && movedTopic?.group === "coding", "deleteCustomGroup deletes group and reassigns its topics safely");
} catch (error) {
    check(false, `custom_groups test failed: ${error}`);
} finally {
    await deleteDoc(doc(db, "custom_groups", testGroupId)).catch(() => {});
    await deleteDoc(doc(db, "custom_topics", testTopicId)).catch(() => {});
}

console.log(failures === 0 ? "\nAll checks passed" : `\n${failures} check(s) failed`);
process.exit(failures === 0 ? 0 : 1);
