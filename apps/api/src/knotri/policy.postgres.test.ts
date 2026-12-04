import { PrismaPg } from "@prisma/adapter-pg";
import type { KnotriPolicyPublishInput } from "@rakazo/contracts";
import type { PrismaClient as PrismaClientType } from "@rakazo/db";
import { PrismaClient } from "@rakazo/db";
import { WorkerRegistry } from "@rakazo/knotri";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { KnotriActor } from "./service.js";
import { createKnotriService } from "./service.js";

/**
 * The floor, against a real database: a Space's own pack, the organization's it inherits, who may
 * publish either, and what a change would do to the tasks already running.
 *
 * The merge arithmetic is the kernel's own suite. What is wired here is: the submit path reads the
 * floor rather than the request, publishing never edits, a Space inside an organization cannot
 * loosen what the organization banned, and a preview answers with the steps a gate would refuse.
 */
const databaseUrl = process.env.DATABASE_URL;
const describePostgres = process.env.VERIFY_DATABASE && databaseUrl ? describe : describe.skip;

const ORG = "knotri-policy-org";
const SPACE = "knotri-policy-space";
const OTHER_SPACE = "knotri-policy-other";
const USER = "knotri-policy-user";
const MEMBER_USER = "knotri-policy-member";
const actor: KnotriActor = { userId: USER, spaceId: SPACE };
const other: KnotriActor = { userId: USER, spaceId: OTHER_SPACE };
const member: KnotriActor = { userId: MEMBER_USER, spaceId: SPACE };

describePostgres("knotri policy packs (PostgreSQL)", () => {
  let prisma: PrismaClientType;

  beforeAll(async () => {
    const url = new URL(databaseUrl as string);
    url.searchParams.set("options", "-c app.rls_bypass=on");
    prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: url.toString() }) });

    await prisma.organization.upsert({
      where: { id: ORG },
      create: { id: ORG, name: "Policy Org", slug: ORG, createdAt: new Date() },
      update: {},
    });
    for (const [id, name] of [
      [USER, "Policy Admin"],
      [MEMBER_USER, "Policy Member"],
    ] as const) {
      await prisma.user.upsert({
        where: { id },
        create: { id, name, email: `${id}@example.test` },
        update: {},
      });
    }
    for (const [id, name] of [
      [SPACE, "Policy Space"],
      [OTHER_SPACE, "Policy Other"],
    ] as const) {
      await prisma.space.upsert({
        where: { id },
        create: { id, organizationId: ORG, name, createdAt: new Date() },
        update: {},
      });
    }
    for (const [userId, role] of [
      [USER, "owner"],
      [MEMBER_USER, "member"],
    ] as const) {
      await prisma.member.upsert({
        where: { organizationId_userId: { organizationId: ORG, userId } },
        create: {
          id: `member-${userId}`,
          organizationId: ORG,
          userId,
          role,
          createdAt: new Date(),
        },
        update: { role },
      });
    }
  });

  async function clear(spaceId: string) {
    await prisma.knotriTask.deleteMany({ where: { spaceId } });
    await prisma.knotriCovenant.deleteMany({ where: { spaceId } });
    await prisma.knotriPeerNotification.deleteMany({ where: { spaceId } });
  }

  beforeEach(async () => {
    await clear(SPACE);
    await clear(OTHER_SPACE);
    await prisma.knotriOrgPolicy.deleteMany({ where: { organizationId: ORG } });
  });

  afterAll(async () => {
    await prisma?.knotriOrgPolicy.deleteMany({ where: { organizationId: ORG } });
    for (const spaceId of [SPACE, OTHER_SPACE])
      await prisma?.knotriCovenant.deleteMany({ where: { spaceId } });
    await prisma?.$disconnect();
  });

  /** A personal covenant that permits everything, which is what a floor has to survive. */
  async function looseCovenant(service: ReturnType<typeof createKnotriService>) {
    return service.saveCovenant(actor, {
      scope: "personal",
      name: "我的义核",
      expectedVersion: 0,
      body: {
        id: "pc-1",
        version: 1,
        forbidden: [],
        approval: { autoApprove: true, riskTriggers: [], riskClass: "low" },
        valuePriority: [],
      },
    });
  }

  function service(workers = new WorkerRegistry()) {
    return createKnotriService({ prisma, workers });
  }

  function draft(overrides: Partial<KnotriPolicyPublishInput> = {}): KnotriPolicyPublishInput {
    return {
      scope: "space",
      forbidden: [{ label: "不要退款", actionKinds: ["refund"] }],
      approval: { autoApprove: false, riskClass: "medium", riskTriggers: [] },
      requireEvidence: true,
      autoReseal: false,
      valuePriority: ["正确性"],
      note: "第一版：把退款和口头验收先停掉",
      ...overrides,
    };
  }

  async function submit(
    instance: ReturnType<typeof createKnotriService>,
    personalCovenantId: string,
    successCriteria: { kind: string; value: string }[] = [{ kind: "text_present", value: "¥999" }],
    actionKind = "navigate",
  ) {
    return instance.submit(actor, {
      objective: "对比价格",
      personalCovenantId,
      taskCovenant: {
        id: "cv-task-policy",
        objective: "对比价格",
        successCriteria,
        forbiddenLabels: [],
      },
      graph: {
        rootGoal: "比价",
        rollbackPoint: "s1",
        steps: [
          {
            id: "s1",
            intent: "打开列表页",
            actionKind,
            target: "https://shop.example/list",
            dependsOn: [],
            optional: false,
          },
        ],
      },
    });
  }

  /** The covenant a task was frozen under, read back the way a verifier would. */
  async function frozenCovenant(taskId: string) {
    const task = await prisma.knotriTask.findUnique({ where: { id: taskId } });
    if (!task) throw new Error(`no task ${taskId}`);
    const row = await prisma.knotriCovenant.findUnique({ where: { id: task.covenantId } });
    if (!row) throw new Error(`no covenant ${task.covenantId}`);
    return row.body as Record<string, unknown>;
  }

  it("publishes a first version and answers with what is in force", async () => {
    const instance = service();
    const pack = await instance.policies.publish(actor, draft({ scope: "space" }));

    expect(pack.version).toBe(1);
    expect(pack.digest).toMatch(/^sha256:/);
    expect(pack.forbidden[0]).toMatchObject({ label: "不要退款", actionKinds: ["refund"] });
    expect(pack.publishedBy).toBe(actor.userId);
    const view = await instance.policies.get(actor);
    expect(view.pack?.id).toBe(pack.id);
    expect(view.effective?.digest).toBe(pack.digest);
    expect(view.canPublish).toBe(true);
    expect(view.organization).toBeNull();
  });

  it("refuses a publisher who is not an organization admin", async () => {
    const instance = service();
    await expect(
      instance.policies.publish(member, draft({ scope: "space" })),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect((await instance.policies.get(member)).canPublish).toBe(false);
  });

  it("supersedes the older version without ever losing it", async () => {
    const instance = service();
    const first = await instance.policies.publish(actor, draft({ scope: "space" }));
    const second = await instance.policies.publish(
      actor,
      draft({
        scope: "space",
        approval: { autoApprove: false, riskClass: "high", riskTriggers: ["payment"] },
        requireEvidence: true,
        note: "第二版：风险上限提到高",
      }),
    );

    expect(second.version).toBe(2);
    const history = await instance.policies.history(SPACE);
    expect(history.space.current).toBe(second.id);
    expect(history.space.items.map((item) => item.version)).toEqual([2, 1]);
    expect(history.space.items[1]?.note).toContain("第一版");
    const old = await prisma.knotriCovenant.findUnique({ where: { id: first.id } });
    expect(old?.status).toBe("superseded");
  });

  it("puts a new task under the floor even when the person's covenant allows everything", async () => {
    const instance = service();
    await instance.policies.publish(actor, draft({ scope: "space" }));
    const personal = await looseCovenant(instance);
    const submitted = await submit(instance, personal.id);

    const covenant = await frozenCovenant(submitted.taskId);
    expect(covenant.approval).toMatchObject({ autoApprove: false, riskClass: "medium" });
    expect(covenant.forbidden).toEqual([
      expect.objectContaining({ label: "不要退款", actionKinds: ["refund"] }),
    ]);
    expect(covenant.policyDigest).toMatch(/^sha256:/);
  });

  it("refuses a task that cannot give the kernel something to check", async () => {
    const instance = service();
    await instance.policies.publish(actor, draft({ scope: "space" }));
    const personal = await looseCovenant(instance);

    await expect(
      submit(instance, personal.id, [{ kind: "manual", value: "看起来可以" }]),
    ).rejects.toThrow("policy_requires_checkable_evidence");
  });

  it("leaves a Space with no policy exactly as it was", async () => {
    const instance = service();
    const personal = await looseCovenant(instance);
    const submitted = await submit(instance, personal.id);

    const covenant = await frozenCovenant(submitted.taskId);
    expect(covenant.policyDigest).toBeNull();
    expect(covenant.approval).toMatchObject({ autoApprove: true });
    expect((await instance.policies.get(actor)).pack).toBeNull();
    expect((await instance.policies.get(actor)).effective).toBeNull();
  });

  it("does not apply one Space's own floor to a sibling Space", async () => {
    const instance = service();
    await instance.policies.publish(actor, draft({ scope: "space" }));

    const view = await instance.policies.get(other);
    expect(view.pack).toBeNull();
    expect(view.effective).toBeNull();
  });

  it("inherits the organization's floor and only lets a Space tighten it", async () => {
    const instance = service();
    const orgPack = await instance.policies.publish(
      actor,
      draft({
        scope: "organization",
        forbidden: [{ label: "不要退款", actionKinds: ["refund"] }],
        requireEvidence: false,
        autoReseal: true,
        note: "组织：退款一律停止",
      }),
    );
    expect(orgPack.version).toBe(1);

    const spacePack = await instance.policies.publish(
      actor,
      draft({
        scope: "space",
        forbidden: [{ label: "不要发邮件", actionKinds: ["send_email"] }],
        requireEvidence: false,
        autoReseal: false,
        note: "Space：再加一条邮件",
      }),
    );

    const view = await instance.policies.get(actor);
    expect(view.organization?.id).toBe(orgPack.id);
    expect(view.pack?.id).toBe(spacePack.id);
    // The composed floor carries both rules, and says which documents it came from.
    expect(view.effective?.forbidden.map((rule) => rule.label).sort()).toEqual([
      "不要发邮件",
      "不要退款",
    ]);
    expect(view.effective?.sources.map((source) => source.scope)).toEqual([
      "organization",
      "space",
    ]);
    // `autoReseal` is an OR: the organization's decision holds in every Space it owns.
    expect(view.effective?.autoReseal).toBe(true);

    // A sibling Space gets the organization's floor without the Space's extra rule.
    const sibling = await instance.policies.get(other);
    expect(sibling.organization?.id).toBe(orgPack.id);
    expect(sibling.pack).toBeNull();
    expect(sibling.effective?.forbidden.map((rule) => rule.label)).toEqual(["不要退款"]);
  });

  it("composes the organization and Space floors when a task is submitted", async () => {
    const instance = service();
    await instance.policies.publish(
      actor,
      draft({
        scope: "organization",
        forbidden: [{ label: "不要退款", actionKinds: ["refund"] }],
        requireEvidence: false,
        autoReseal: false,
        note: "组织：退款一律停止",
      }),
    );
    await instance.policies.publish(
      actor,
      draft({
        scope: "space",
        forbidden: [{ label: "不要发邮件", actionKinds: ["send_email"] }],
        requireEvidence: false,
        autoReseal: false,
        note: "Space：再加一条邮件",
      }),
    );
    const personal = await looseCovenant(instance);
    const submitted = await submit(instance, personal.id);

    const covenant = await frozenCovenant(submitted.taskId);
    expect((covenant.forbidden as { label: string }[]).map((rule) => rule.label).sort()).toEqual([
      "不要发邮件",
      "不要退款",
    ]);
    expect(covenant.policyDigest).toBe((await instance.policies.get(actor)).effective?.digest);
  });

  it("keeps a task frozen under the version it started with after a new one lands", async () => {
    const instance = service();
    const first = await instance.policies.publish(
      actor,
      draft({
        scope: "space",
        requireEvidence: false,
        approval: { autoApprove: true, riskClass: "low", riskTriggers: [] },
      }),
    );
    const personal = await looseCovenant(instance);
    const submitted = await submit(instance, personal.id);
    const before = await frozenCovenant(submitted.taskId);

    await instance.policies.publish(
      actor,
      draft({
        scope: "space",
        forbidden: [
          { label: "不要退款", actionKinds: ["refund"] },
          { label: "不要发邮件", actionKinds: ["send_email"] },
        ],
        approval: { autoApprove: false, riskClass: "high", riskTriggers: [] },
        requireEvidence: true,
        note: "第二版收紧",
      }),
    );

    // Same task, still the old floor: a receipt issued tomorrow has to agree with today's rules.
    expect(await frozenCovenant(submitted.taskId)).toEqual(before);
    expect(before.policyDigest).not.toBe(
      (await instance.policies.get(actor)).effective?.digest ?? "",
    );
    expect(first.version).toBe(1);
  });

  it("previews which running tasks a draft would stop, and where", async () => {
    const instance = service();
    const personal = await looseCovenant(instance);
    const submitted = await submit(instance, personal.id, undefined, "upload");

    const impact = await instance.policies.impact(actor, {
      draft: draft({
        scope: "space",
        forbidden: [{ label: "不要上传", actionKinds: ["upload"] }],
        requireEvidence: false,
        note: "上传也要停",
      }),
    });

    expect(impact.counts.running).toBe(1);
    expect(impact.counts.affected).toBe(1);
    expect(impact.tasks[0]).toMatchObject({
      taskId: submitted.taskId,
      rules: ["policy-forbidden-1"],
      steps: ["s1"],
    });
    // The draft was not published by previewing it.
    expect((await instance.policies.get(actor)).pack).toBeNull();
  });

  it("reports the evidence rule in the preview when the floor would refuse the plan", async () => {
    const instance = service();
    const personal = await looseCovenant(instance);
    await submit(instance, personal.id, [{ kind: "manual", value: "看起来可以" }]);

    const impact = await instance.policies.impact(actor, {
      draft: draft({
        scope: "space",
        forbidden: [],
        requireEvidence: true,
        note: "不接受口头验收",
      }),
    });

    expect(impact.tasks[0]?.problems).toEqual(["policy_requires_checkable_evidence"]);
    expect(impact.counts.steps).toBe(0);
  });
});
