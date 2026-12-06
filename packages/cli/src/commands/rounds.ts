import type {
  CreateRoundBody,
  QueryJudgeClient,
  Round,
} from "@queryjudge/api-client";
import type { RoundFlags } from "../args.js";
import { EXIT_OK, RuntimeError, UsageError } from "../errors.js";
import { pollUntil } from "../poll.js";

/** Inputs shared by the `round` subcommands. */
export interface RoundCommandOptions {
  /** API client; tests inject a fake, production resolves config and builds one. */
  client: QueryJudgeClient;
  flags: RoundFlags;
  json: boolean;
  /** Whole-command budget in milliseconds, shared by every poll in the command. */
  timeoutMs: number;
  intervalMs: number;
  now: () => number;
  sleep: (ms: number) => Promise<void>;
  stdout: (text: string) => void;
}

/** Runs `qj round <create|start|wait>`. */
export async function runRound(
  args: string[],
  options: RoundCommandOptions,
): Promise<number> {
  assertRoundInvocation(args);
  const [action, ...rest] = args;
  switch (action) {
    case "create":
      return createRound(rest, options);
    case "start":
      return startRound(rest, options);
    case "wait":
      return waitRound(rest, options);
    case undefined:
      throw new UsageError("round 需要子命令: create, start, wait。");
    default:
      throw new UsageError(`未知 round 子命令: ${action}`);
  }
}

const ROUND_ACTIONS = new Set(["create", "start", "wait"]);

/**
 * Validates the subcommand word and positional shape. `main` calls this before
 * resolving config so usage mistakes do not surface as missing-config errors.
 */
export function assertRoundInvocation(args: string[]): void {
  const [action, ...rest] = args;
  if (action === undefined) {
    throw new UsageError("round 需要子命令: create, start, wait。");
  }
  if (!ROUND_ACTIONS.has(action)) {
    throw new UsageError(`未知 round 子命令: ${action}`);
  }
  if (action === "create") {
    if (rest.length > 0) {
      throw new UsageError(`多余的参数: ${rest.join(" ")}`);
    }
    return;
  }
  const id = rest[0]?.trim();
  if (id === undefined || id === "") {
    throw new UsageError("需要 <round-id>。");
  }
  if (rest.length > 1) {
    throw new UsageError(`多余的参数: ${rest.slice(1).join(" ")}`);
  }
}

function remaining(deadline: number, now: () => number): number {
  return Math.max(0, deadline - now());
}

function describeRound(round: Round): string {
  return `round ${round.id} 状态 ${round.status}`;
}

function emit(options: RoundCommandOptions, round: Round): void {
  if (options.json) {
    options.stdout(
      `${JSON.stringify({ round_id: round.id, status: round.status })}\n`,
    );
    return;
  }
  options.stdout(`round ${round.id} ${round.status}\n`);
}

function parseJudging(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    throw new UsageError("--judging 必须是有效的 JSON。");
  }
}

function requireRoundId(args: string[]): string {
  const id = args[0]?.trim();
  if (id === undefined || id === "") {
    throw new UsageError("需要 <round-id>。");
  }
  if (args.length > 1) {
    throw new UsageError(`多余的参数: ${args.slice(1).join(" ")}`);
  }
  return id;
}

/** Polls while a collecting round finishes fetching and becomes a draft. */
function pollToDraft(
  options: RoundCommandOptions,
  roundId: string,
  deadline: number,
): Promise<Round> {
  return pollUntil<Round>({
    read: () => options.client.rounds.get(roundId),
    isDone: (round) => round.status === "draft",
    describe: describeRound,
    timeoutMs: remaining(deadline, options.now),
    intervalMs: options.intervalMs,
    now: options.now,
    sleep: options.sleep,
  });
}

/**
 * Polls until the round is done. A round still in `collecting`/`draft` needs a
 * human to start it, so that is reported immediately rather than waited on.
 */
function waitForDone(
  options: RoundCommandOptions,
  roundId: string,
  deadline: number,
): Promise<Round> {
  return pollUntil<Round>({
    read: async () => {
      const round = await options.client.rounds.get(roundId);
      if (round.status === "collecting" || round.status === "draft") {
        throw new RuntimeError(
          `轮次 ${roundId} 处于 ${round.status}，需要先启动：qj round start ${roundId}`,
        );
      }
      return round;
    },
    isDone: (round) => round.status === "done",
    describe: describeRound,
    timeoutMs: remaining(deadline, options.now),
    intervalMs: options.intervalMs,
    now: options.now,
    sleep: options.sleep,
  });
}

async function createRound(
  args: string[],
  options: RoundCommandOptions,
): Promise<number> {
  if (args.length > 0) {
    throw new UsageError(`多余的参数: ${args.join(" ")}`);
  }
  const project = options.flags.project?.trim();
  if (project === undefined || project === "") {
    throw new UsageError("round create 需要 --project <id>。");
  }
  const name = options.flags.name?.trim();
  if (name === undefined || name === "") {
    throw new UsageError("round create 需要 --name <name>。");
  }

  const body: CreateRoundBody = { name };
  if (options.flags.searchSource !== undefined) {
    body.search_source_id = options.flags.searchSource;
  }
  if (options.flags.querySet !== undefined) {
    body.query_set_id = options.flags.querySet;
  }
  if (options.flags.topN !== undefined) {
    body.top_n = options.flags.topN;
  }
  if (options.flags.judging !== undefined) {
    body.judging = parseJudging(options.flags.judging);
  }

  const deadline = options.now() + options.timeoutMs;
  let round = (await options.client.rounds.create(project, body)).round;

  if (options.flags.start === true) {
    if (round.status === "collecting") {
      round = await pollToDraft(options, round.id, deadline);
    }
    round = (await options.client.rounds.start(round.id)).round;
  }

  if (options.flags.wait === true) {
    round = await waitForDone(options, round.id, deadline);
  }

  emit(options, round);
  return EXIT_OK;
}

async function startRound(
  args: string[],
  options: RoundCommandOptions,
): Promise<number> {
  const roundId = requireRoundId(args);
  const round = (await options.client.rounds.start(roundId)).round;
  emit(options, round);
  return EXIT_OK;
}

async function waitRound(
  args: string[],
  options: RoundCommandOptions,
): Promise<number> {
  const roundId = requireRoundId(args);
  const deadline = options.now() + options.timeoutMs;
  const round = await waitForDone(options, roundId, deadline);
  emit(options, round);
  return EXIT_OK;
}
