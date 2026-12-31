/**
 * 静态回归探针：`node probe.mjs`
 *
 * 这个仓库没有前端测试环境，能自动验的只有「宿主侧纯逻辑 + 产物形状」这一层：
 *
 *   1. `index.js` 的探测/构造/状态机（注入时间与 /proc 读取，不碰真实 systemd）；
 *   2. 包与路由的对外契约（路径、常量、只 import `node:` 内建、没有裸包名导入）；
 *   3. `client.js` 仍注册着 `settings.section`，且 `package.json` 的 `dsh.client` 声明没丢。
 *
 * **它不证明重启真的能成功** —— 那需要一次真实的 `systemctl restart`，只能在界面上由人触发。
 * 它证明的是：真正开火之前，那条 `systemd-run` 命令与空闲闸的形状是对的（只构造、不执行）。
 */

import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
	compareVersions,
	createIdleWatch,
	createMachineStore,
	createRestartControl,
	agentIdOf,
	createToolGate,
	describeAgentTools,
	createVersionChecker,
	describeHost,
	describeRunningSession,
	detectSupervisor,
	formatDuration,
	parseServiceUnit,
	parseVersion,
	registerRoutes,
	resolveDshVersion,
	resolveUnit,
	restartUnitArgv,
	sanitizeMachineName,
	stateFilePath,
	summariseVersions,
	versionUpdateLevel,
	DSH_PACKAGE,
	DSH_VERSION_ENV,
	AGENT_TOOLS_DEFAULT,
	FIRE_DELAY_SEC,
	MACHINE_NAME_MAX,
	QUIET_MS,
	REGISTRY_ENV,
	ROUTE_CANCEL,
	ROUTE_MACHINE,
	ROUTE_AGENT_TOOLS,
	ROUTE_RESTART,
	ROUTE_SCHEDULE,
	ROUTE_STATUS,
	ROUTE_VERSION,
	STATE_FILE,
	UNIT_ENV,
	VERSION_TTL_MS,
} from './index.js';

// —— 探针必须与「跑它这台机器此刻的状态」无关 ——
// apply() 会读 `$DSH_HOME/setting-pro.json` 里的 `agentTools` 决定要不要注册那三个重启工具。
// 以前它读的是**真实**文件：用户在界面上把开关关掉（2026-10-18 实测 `agentTools:false`），
// 探针就一个工具都注册不上，组 7 拿 `fake.tools.get('dsh_restart_status')` 直接 TypeError 崩掉 ——
// 「测试跑不跑得过」变成了「用户界面上勾没勾」，这是错的。这里把 DSH_HOME 指到仓库里的临时目录。
// index.js 顶层不读 env（`stateFilePath()` 在调用时才读），所以在 import 之后、任何 apply 之前设好即可。
const probeHome = fileURLToPath(new URL('./.probe-env/', import.meta.url));
mkdirSync(probeHome, { recursive: true });
rmSync(probeHome + '/setting-pro.json', { force: true });
process.env.DSH_HOME = probeHome;

let passed = 0;
const failures = [];

function check(name, condition, detail = '') {
	if (condition) {
		passed += 1;
		return;
	}
	failures.push(name + (detail === '' ? '' : ' — ' + detail));
}

function equal(name, actual, expected) {
	check(name, actual === expected, 'expected ' + JSON.stringify(expected) + ', got ' + JSON.stringify(actual));
}

function deepEqual(name, actual, expected) {
	const a = JSON.stringify(actual);
	const b = JSON.stringify(expected);
	check(name, a === b, 'expected ' + b + ', got ' + a);
}

// #region 1. cgroup → 单元名

equal(
	'parseServiceUnit: 真实 dsh.service cgroup 行',
	parseServiceUnit('0::/user.slice/user-1000.slice/user@1000.service/app.slice/dsh.service\n'),
	'dsh.service'
);
equal(
	'parseServiceUnit: 只用叶子，路径里的 user@1000.service 不参与竞争',
	parseServiceUnit('0::/user.slice/user-1000.slice/user@1000.service/app.slice/dsh.service\n'),
	'dsh.service'
);
equal(
	'parseServiceUnit: 叶子是 scope 时返回 null（绝不回退到上一层的 user@1000.service）',
	parseServiceUnit('0::/user.slice/user-1000.slice/user@1000.service/app.slice/dsh-subprocess-1-abc.scope\n'),
	null
);
equal('parseServiceUnit: 完全没有 .service', parseServiceUnit('0::/\n'), null);

// #endregion

// #region 2. supervisor 探测：两条信号缺一不可

const markedEnv = { INVOCATION_ID: 'abc', JOURNAL_STREAM: '10:1' };
const bareEnv = {};
equal('detectSupervisor: 标记 + 父进程 systemd', detectSupervisor(markedEnv, 4242, () => 'systemd'), 'systemd');
equal('detectSupervisor: 标记 + ppid=1', detectSupervisor(markedEnv, 1, () => null), 'systemd');
equal('detectSupervisor: 只有标记、父进程是 shell（后代继承）', detectSupervisor(markedEnv, 4242, () => 'bash'), null);
equal('detectSupervisor: 只有 ppid=1、没有标记', detectSupervisor(bareEnv, 1, () => 'systemd'), null);
equal('detectSupervisor: JOURNAL_STREAM 单条也够', detectSupervisor({ JOURNAL_STREAM: '10:1' }, 4242, () => 'systemd'), 'systemd');

// #endregion

// #region 3. 单元解析优先级：env → cgroup → 兜底

deepEqual(
	'resolveUnit: env 覆盖优先',
	resolveUnit({ env: { [UNIT_ENV]: 'dsh-staging.service' }, cgroup: () => '0::/x/dsh.service\n' }),
	{ unit: 'dsh-staging.service', source: 'env' }
);
deepEqual(
	'resolveUnit: 从 cgroup 解析',
	resolveUnit({ env: {}, cgroup: () => '0::/user.slice/user-1000.slice/user@1000.service/app.slice/dsh.service\n' }),
	{ unit: 'dsh.service', source: 'cgroup' }
);
deepEqual(
	'resolveUnit: cgroup 读不到时兜底',
	resolveUnit({
		env: {},
		cgroup: () => {
			throw new Error('ENOENT (非 Linux)');
		}
	}),
	{ unit: 'dsh', source: 'fallback' }
);

// #endregion

// #region 4. 重启命令：必须走游离临时单元，且带延迟

const argv = restartUnitArgv({ unit: 'dsh.service', delaySec: 3, now: 1_700_000_000_000 });
equal('restartUnitArgv: 用 systemd-run', argv.command, 'systemd-run');
deepEqual('restartUnitArgv: 参数逐条正确', argv.args, [
	'--user',
	'--collect',
	'--unit=dsh-restart-setting-pro-1700000000000',
	'--description=dsh restart requested by setting-pro',
	'--on-active=3s',
	'systemctl',
	'--user',
	'restart',
	'dsh.service'
]);
equal('restartUnitArgv: fireAt = now + delay', argv.fireAt, 1_700_000_000_000 + FIRE_DELAY_SEC * 1000);
check('restartUnitArgv: 含 --user（用户 manager 才有权限）', argv.args.includes('--user'));
check('restartUnitArgv: 含 --collect（跑完不留垃圾单元）', argv.args.includes('--collect'));
check('restartUnitArgv: 延迟不为 0（否则应答回不去）', /^--on-active=\d+s$/u.test(argv.args[4]) && argv.args[4] !== '--on-active=0s');
check('restartUnitArgv: 目标单元是最后两个参数', argv.args[argv.args.length - 2] === 'restart' && argv.args[argv.args.length - 1] === 'dsh.service');

// #endregion

// #region 5. 空闲闸状态机（注入时钟，不真的等 10 秒）

let clock = 1_000;
const watch = createIdleWatch({ now: () => clock, quietMs: QUIET_MS });
equal('idle: 未排程时不轮询开火', watch.poll(false), false);
watch.arm();
equal('idle: 排程后先记起点', watch.poll(true), false);
equal('idle: 繁忙时静默为 0', watch.quietMs(), 0);
clock += 5_000;
equal('idle: 繁忙不计时', watch.poll(true), false);
equal('idle: 繁忙后仍为 0', watch.quietMs(), 0);
// 转空闲：第一次 poll 只记起点
watch.poll(false);
clock += QUIET_MS - 1;
equal('idle: 差 1ms 不开火', watch.poll(false), false);
clock += 1;
equal('idle: 满窗开火', watch.poll(false), true);
equal('idle: 开火后自动收排程', watch.armed, false);
equal('idle: 收排程后不再开火', watch.poll(false), false);
// 活动清零
watch.arm();
watch.poll(false);
clock += 6_000;
watch.reset();
equal('idle: 有活动即清零', watch.quietMs(), 0);
watch.disarm();
equal('idle: 取消后排程为空', watch.armed, false);

// #endregion

// #region 6. 产物形状：路由、常量、依赖边界

equal('route: status 路径', ROUTE_STATUS, '/setting-pro/status');
equal('route: restart 路径', ROUTE_RESTART, '/setting-pro/restart');
equal('route: schedule 路径', ROUTE_SCHEDULE, '/setting-pro/schedule');
equal('route: cancel 路径', ROUTE_CANCEL, '/setting-pro/cancel');
check('常量: 空闲窗 10s', QUIET_MS === 10_000);
check('常量: 延迟 3s', FIRE_DELAY_SEC === 3);

const host = readFileSync(new URL('./index.js', import.meta.url), 'utf8');
const bareImports = [...host.matchAll(/from\s+'([^']+)'/gu)].map((m) => m[1]).filter((spec) => !spec.startsWith('node:') && !spec.startsWith('.'));
deepEqual('index.js: 只 import node: 内建与相对路径', bareImports, []);
check('index.js: 不再是无行为的空 apply', !/export function apply\(\)\s*\{\s*\}/u.test(host));
check('index.js: 声明了四个硬依赖服务', /export const inject = \['webServer', 'connection', 'agents', 'tools'\]/u.test(host));
check('index.js: 没有给模型「立即重启」工具', !host.includes("name: 'dsh_restart_now'") && !host.includes('dsh_restart_now'));

const client = readFileSync(new URL('./client.js', import.meta.url), 'utf8');
check('client.js: 仍注册 settings.section', client.includes("'settings.section'"));
check('client.js: 面板几何覆盖仍在', client.includes('data-shortcut-modal'));

const manifest = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8'));
deepEqual('package.json: dsh.client.inject 声明了 layout 包', manifest.dsh.client.inject, [
	'@deepseek-ai/dsh-client-ui-settings-general',
	'@deepseek-ai/dsh-client-ui-layout',
	'@deepseek-ai/dsh-client-locale'
]);
equal('package.json: platform 仍是 web', manifest.dsh.client.platform, 'web');
check('package.json: bundle patch 仍指向 cordis.patch.yml', manifest.dsh.bundle.patch === './cordis.patch.yml');

// #endregion

// #region 7. Host 半边挂载与路由契约（假 ctx，绝不真的触发重启）

/** 假 Host 上下文：记录注册了哪些路由/工具/事件，不碰真实 systemd。 */
function fakeHostCtx({ running = [], rejection = undefined, get = undefined } = {}) {
	const routes = new Map();
	const tools = new Map();
	const events = new Map();
	const disposers = [];
	const ctx = {
		connection: { requestRejection: () => rejection },
		webServer: {
			register: (route) => {
				routes.set(route.path, route);
				return () => routes.delete(route.path);
			}
		},
		tools: {
			register: (tool) => {
				tools.set(tool.name, tool);
				return () => tools.delete(tool.name);
			}
		},
		agents: { list: () => running },
		...(get === undefined ? {} : { get }),
		effect: (fn) => {
			const disposer = fn();
			if (typeof disposer === 'function') disposers.push(disposer);
			return disposer;
		},
		on: (event, listener) => {
			events.set(event, listener);
			return () => events.delete(event);
		}
	};
	return { ctx, routes, tools, events, disposers };
}

/**
 * 从 README 协议表那一行里抽出**顶层**字段名。
 *
 * 不能直接 `\{([^}]*)\}`：那份清单里有嵌套（`runningSessions[{sessionId, workspace, title}]`），
 * 非嵌套的正则只会匹到最内层那一段。这里按花括号深度扫一遍，只取深度 0 的逗号分隔项。
 * @param line - 表格行。
 * @returns 字段名数组（`running[]` 归一成 `running`）。
 */
function topLevelFields(line) {
	const start = line.indexOf('{');
	const end = line.lastIndexOf('}');
	if (start === -1 || end <= start) return [];
	const body = line.slice(start + 1, end);
	const names = [];
	let depth = 0;
	let current = '';
	for (const char of body) {
		if (char === '{' || char === '[') depth += 1;
		else if (char === '}' || char === ']') depth -= 1;
		if (char === ',' && depth === 0) {
			names.push(current);
			current = '';
			continue;
		}
		current += char;
	}
	names.push(current);
	return names
		.map((entry) => entry.trim().replace(/[[{].*$/u, '').trim())
		.filter((name) => /^[A-Za-z][A-Za-z0-9]*$/u.test(name));
}

/** 假请求：能按需把 body 推给监听器（handler 注册监听是同步发生的）。 */
function fakeRequest({ method = 'GET', headers = {}, body = undefined } = {}) {
	const listeners = new Map();
	const req = {
		method,
		headers,
		on(event, listener) {
			const list = listeners.get(event) ?? [];
			list.push(listener);
			listeners.set(event, list);
			return req;
		},
		destroy() {},
		push() {
			if (body !== undefined) for (const listener of listeners.get('data') ?? []) listener(Buffer.from(body));
			for (const listener of listeners.get('end') ?? []) listener();
		}
	};
	return req;
}

/** 假应答：只记状态码、头与正文。 */
function fakeResponse() {
	return {
		statusCode: 0,
		headers: {},
		body: '',
		setHeader(name, value) {
			this.headers[name] = value;
		},
		end(text) {
			this.body = text === undefined ? '' : String(text);
		}
	};
}

async function callRoute(routes, path, options = {}) {
	const route = routes.get(path);
	if (route === undefined) return { statusCode: -1, headers: {}, body: '' };
	const req = fakeRequest(options);
	const res = fakeResponse();
	const pending = route.handler(req, res);
	req.push();
	await pending;
	return res;
}

const fake = fakeHostCtx({
	// ⚠️ 真实 `ctx.agents.list()` 的条目形状：id 挂在 `agent.id` 上（官方 enter() 断言
	// `agent.id === agent.session.id`），**没有 `agent.sessionId`**。以前这份假数据两个都给，
	// 比真实更宽松，于是代码里 `String(agent.sessionId)` 的 bug 探针看不见（2026-10-18）。
	running: [{
		id: 'session-x',
		status: 'running',
		session: { id: 'session-x', header: { cwd: '/data/ai/dsh/dsh_setting_pro/' } }
	}],
	// 假 sessionTitle 服务：get(session) 返回标题快照（真实服务同名同形）。
	get: (name) => (name === 'sessionTitle' ? { get: () => ({ title: '把尺寸调大' }) } : undefined)
});
const { apply } = await import('./index.js');
// 版本检查器在 apply() 里自己建（会用真实 fetch）：把 registry 指到一个必然连不上的地址，
// 让这条路由的契约测试不发外部网络，同时走一遍「查询失败仍是 200 + 带 error」的路径。
const savedRegistry = process.env[REGISTRY_ENV];
process.env[REGISTRY_ENV] = 'http://127.0.0.1:1';
apply(fake.ctx);

deepEqual(
	'apply: 注册七条路由',
	[...fake.routes.keys()].sort(),
	[ROUTE_AGENT_TOOLS, ROUTE_CANCEL, ROUTE_MACHINE, ROUTE_RESTART, ROUTE_SCHEDULE, ROUTE_STATUS, ROUTE_VERSION].sort()
);
deepEqual(
	'apply: 注册三个工具（没有「立即重启」）',
	[...fake.tools.keys()].sort(),
	['dsh_restart_cancel', 'dsh_restart_status', 'dsh_restart_when_idle']
);
check('apply: 订阅了 agent/status（有活动就清零静默窗）', fake.events.has('agent/status'));

for (const [name, tool] of fake.tools) {
	check('工具 ' + name + ': 有 parameters/output/render', typeof tool.parameters === 'object'
		&& typeof tool.output?.schema === 'object' && typeof tool.output?.render === 'function');
}

const statusRes = await callRoute(fake.routes, ROUTE_STATUS);
equal('route status: 200', statusRes.statusCode, 200);
check('route status: 是 JSON', String(statusRes.headers['content-type'] ?? '').includes('application/json'));
const snapshot = JSON.parse(statusRes.body);
/** 真实运行时（本沙箱）的那份快照；后面几组判据都用它。 */
const fakeHostStatus = snapshot;
check('route status: 带 bootId / unit / plan', typeof snapshot.bootId === 'string' && typeof snapshot.unit === 'string'
	&& snapshot.plan.command === 'systemd-run' && snapshot.plan.args.includes('--user'));
equal('route status: 认出忙（1 个 running 会话）', snapshot.busy, true);
equal('route status: runningCount', snapshot.runningCount, 1);
check('route status: running 仍是 id 数组（对外契约不变）',
	Array.isArray(snapshot.running) && snapshot.running[0] === 'session-x');
deepEqual('route status: runningSessions 带工作区与标题', snapshot.runningSessions,
	[{ sessionId: 'session-x', workspace: 'dsh_setting_pro', title: '把尺寸调大' }]);
// 标题缓存：两次连读 `/status` 不该把 sessionTitle 折两次（它每次要扫全量事件）。
let titleCalls = 0;
const countingFake = fakeHostCtx({
	running: [{ id: 's-cache', status: 'running', session: { id: 's-cache', header: { cwd: '/data/ai/x' } } }],
	get: (name) => (name === 'sessionTitle' ? {
		get: () => {
			titleCalls += 1;
			return { title: '缓存测试' };
		}
	} : undefined)
});
apply(countingFake.ctx);
await callRoute(countingFake.routes, ROUTE_STATUS);
await callRoute(countingFake.routes, ROUTE_STATUS);
equal('route status: 标题按 sessionId 缓存（TTL 内两次读只折一次）', titleCalls, 1);
for (const dispose of countingFake.disposers) dispose();

// —— 回归（2026-10-18 用户实测的 bug）：四个在跑的会话悬停显示同一个标题 ——
// 根因：`ctx.agents.list()` 的条目上 id 挂在 `agent.id`，没有 `agent.sessionId`；
// 早先 `String(agent.sessionId)` 让每个会话的缓存 key 都变成字符串 "undefined"，
// 于是第一个会话折出来的标题被复用到全部会话（工作区不缓存，所以工作区看着是对的、标题全一样）。
{
	const titlesById = new Map([
		['sess-a', '把尺寸调大'],
		['sess-b', '修 sidebar 终端'],
		['sess-c', '整理 issue']
	]);
	const multiFake = fakeHostCtx({
		running: [...titlesById.keys()].map((id) => ({
			id,
			status: 'running',
			session: { id, header: { cwd: '/data/ai/dsh/' + id } }
		})),
		get: (name) => (name === 'sessionTitle' ? {
			get: (session) => ({ title: titlesById.get(String(session?.id) ?? '') ?? '' })
		} : undefined)
	});
	apply(multiFake.ctx);
	const multi = JSON.parse((await callRoute(multiFake.routes, ROUTE_STATUS)).body);
	equal('多会话: 三个都在跑', multi.runningCount, 3);
	deepEqual('多会话: 每个会话拿到自己的标题（缓存 key 不串）',
		multi.runningSessions.map((item) => item.title), ['把尺寸调大', '修 sidebar 终端', '整理 issue']);
	deepEqual('多会话: sessionId 是真实 id（不是字符串 "undefined"）',
		multi.runningSessions.map((item) => item.sessionId), ['sess-a', 'sess-b', 'sess-c']);
	check('多会话: 没有任何一项的 id 是 "undefined"',
		!JSON.stringify(multi.runningSessions).includes('undefined'));
	// 悬停文本逐行也必须是三个不同的会话（工作区名 = basename(cwd) = sess-a/b/c）
	equal('多会话: 工具输出里三个会话各自成行',
		multi.runningSessions.map((item) => describeRunningSession(item)).join(' | '),
		'sess-a · 把尺寸调大（sess-a） | sess-b · 修 sidebar 终端（sess-b） | sess-c · 整理 issue（sess-c）');
	for (const dispose of multiFake.disposers) dispose();
}
// 没有可用 id 的条目（异常形状）：**不能进缓存**，否则不同会话共用一个槽、标题互串。
{
	let noIdCalls = 0;
	const noIdFake = fakeHostCtx({
		running: [
			{ status: 'running', session: { header: { cwd: '/data/ai/x' } } },
			{ status: 'running', session: { header: { cwd: '/data/ai/y' } } }
		],
		get: (name) => (name === 'sessionTitle' ? {
			get: (session) => {
				noIdCalls += 1;
				return { title: 't' + String(noIdCalls) };
			}
		} : undefined)
	});
	apply(noIdFake.ctx);
	const first = JSON.parse((await callRoute(noIdFake.routes, ROUTE_STATUS)).body);
	const second = JSON.parse((await callRoute(noIdFake.routes, ROUTE_STATUS)).body);
	equal('无 id 条目: sessionId 留空而不是 "undefined"', first.runningSessions[0].sessionId, '');
	check('无 id 条目: 两个会话的工作区各自正确（不共享缓存槽）',
		first.runningSessions.map((item) => item.workspace).join(',') === 'x,y',
		JSON.stringify(first.runningSessions));
	check('无 id 条目: 标题不互串（第二次读仍各折各的）',
		second.runningSessions.map((item) => item.title).join(',') !== second.runningSessions[0].title + ',' + second.runningSessions[0].title,
		JSON.stringify(second.runningSessions));
	for (const dispose of noIdFake.disposers) dispose();
}

const bareFake = fakeHostCtx({ running: [{ id: 'session-bare', status: 'running' }] });
apply(bareFake.ctx);
const bareSnapshot = JSON.parse((await callRoute(bareFake.routes, ROUTE_STATUS)).body);
deepEqual('route status: agent 没有 session 元信息时字段留空，不报错', bareSnapshot.runningSessions,
	[{ sessionId: 'session-bare', workspace: '', title: '' }]);
for (const dispose of bareFake.disposers) dispose();

const rejectedFake = fakeHostCtx({ rejection: 403 });
apply(rejectedFake.ctx);
const rejectedRes = await callRoute(rejectedFake.routes, ROUTE_STATUS);
equal('信任围栏: requestRejection 非 undefined 时直接拒绝', rejectedRes.statusCode, 403);
equal('信任围栏: 拒绝时不给正文', rejectedRes.body, '');
for (const disposer of rejectedFake.disposers) disposer();

// DSH 0.2.2-rc.2 / 0.3.x 移除了 connection.requestRejection，改由 webServer 的 auth 策略准入。
// 这时代码必须跳过手工围栏（否则 TypeError 被 webServer 兜成 400，设置页全部失灵），
// 并且每条路由都要显式声明 auth: 'required'（默认也是 required，显式写出来防止宿主默认值变化）。
const modernFake = fakeHostCtx();
modernFake.ctx.connection = {};
apply(modernFake.ctx);
const modernRes = await callRoute(modernFake.routes, ROUTE_STATUS);
equal('信任围栏(0.3+): connection 无 requestRejection 时不再手拒', modernRes.statusCode, 200);
equal('信任围栏(0.3+): 状态仍能正常返回', JSON.parse(modernRes.body).agentTools, true);
deepEqual('信任围栏(0.3+): 七条路由都显式声明 auth: required',
	[...modernFake.routes.values()].map((route) => route.auth),
	['required', 'required', 'required', 'required', 'required', 'required', 'required']);
for (const disposer of modernFake.disposers) disposer();

const wrongMethod = await callRoute(fake.routes, ROUTE_STATUS, { method: 'POST' });
equal('route status: 非 GET → 405', wrongMethod.statusCode, 405);

const busyRes = await callRoute(fake.routes, ROUTE_RESTART, {
	method: 'POST',
	headers: { 'content-type': 'application/json' },
	body: '{}'
});
equal('route restart: 忙且未 force → 409', busyRes.statusCode, 409);
equal('route restart: 409 带 busy 码', JSON.parse(busyRes.body).code, 'busy');

const badType = await callRoute(fake.routes, ROUTE_RESTART, { method: 'POST', headers: { 'content-type': 'text/plain' }, body: '{}' });
equal('route restart: 非 JSON content-type → 400', badType.statusCode, 400);
const badJson = await callRoute(fake.routes, ROUTE_RESTART, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{oops' });
equal('route restart: 坏 JSON → 400', badJson.statusCode, 400);
const wrongMethod2 = await callRoute(fake.routes, ROUTE_RESTART, { method: 'GET' });
equal('route restart: 非 POST → 405', wrongMethod2.statusCode, 405);

const scheduleRes = await callRoute(fake.routes, ROUTE_SCHEDULE, {
	method: 'POST',
	headers: { 'content-type': 'application/json' },
	body: '{}'
});
if (snapshot.supported === true) {
	equal('route schedule: 支持时 200 且已排程', scheduleRes.statusCode, 200);
	equal('route schedule: armed=true', JSON.parse(scheduleRes.body).armed, true);
} else {
	// 探针自己可能就跑在非 systemd 的沙箱里（父进程是 bwrap）：这条也必须是明确拒绝，不做猜测降级。
	equal('route schedule: 不支持的主机 → 501', scheduleRes.statusCode, 501);
	equal('route schedule: 501 带 unsupported-host', JSON.parse(scheduleRes.body).code, 'unsupported-host');
}
const cancelRes = await callRoute(fake.routes, ROUTE_CANCEL, {
	method: 'POST',
	headers: { 'content-type': 'application/json' },
	body: '{}'
});
equal('route cancel: 200', cancelRes.statusCode, 200);
equal('route cancel: armed=false', JSON.parse(cancelRes.body).armed, false);

const versionRes = await callRoute(fake.routes, ROUTE_VERSION, { method: 'GET' });
equal('route version: 200（查询失败也回 200 + error 字段）', versionRes.statusCode, 200);
const versionPayload = JSON.parse(versionRes.body);
equal('route version: 报的是 dsh 包', versionPayload.package, DSH_PACKAGE);
check('route version: 带 current/checkedAt/ttlMs', 'current' in versionPayload && typeof versionPayload.checkedAt === 'number' && versionPayload.ttlMs === VERSION_TTL_MS);
check('route version: registry 连不上时记录 error', typeof versionPayload.error === 'string' && versionPayload.error !== '');
const versionWrongMethod = await callRoute(fake.routes, ROUTE_VERSION, { method: 'POST' });
equal('route version: 非 GET → 405', versionWrongMethod.statusCode, 405);

// 机器名字：GET 是只读的（探针只读真文件，绝不写）；写路径在下面的 store 组里用假 fs 测。
const machineRes = await callRoute(fake.routes, ROUTE_MACHINE, { method: 'GET' });
equal('route machine: GET 200', machineRes.statusCode, 200);
const machinePayload = JSON.parse(machineRes.body);
check('route machine: 带 name/path/maxLength', typeof machinePayload.name === 'string'
	&& machinePayload.path.endsWith(STATE_FILE) && machinePayload.maxLength === MACHINE_NAME_MAX);
const machineBadBody = await callRoute(fake.routes, ROUTE_MACHINE, {
	method: 'POST',
	headers: { 'content-type': 'application/json' },
	body: '{"name":123}'
});
equal('route machine: 非字符串 name → 400（不静默清除）', machineBadBody.statusCode, 400);
equal('route machine: 400 带 bad-request', JSON.parse(machineBadBody.body).code, 'bad-request');
const machineBadJson = await callRoute(fake.routes, ROUTE_MACHINE, {
	method: 'POST',
	headers: { 'content-type': 'application/json' },
	body: '{oops'
});
equal('route machine: 坏 JSON → 400', machineBadJson.statusCode, 400);
const machineWrongMethod = await callRoute(fake.routes, ROUTE_MACHINE, { method: 'PUT' });
equal('route machine: 非 GET/POST → 405', machineWrongMethod.statusCode, 405);
check('status: 带 machineName 字段', typeof fakeHostStatus.machineName === 'string');
check('status: 带 machineNamePath（指向状态文件）', String(fakeHostStatus.machineNamePath).endsWith(STATE_FILE));

if (savedRegistry === undefined) delete process.env[REGISTRY_ENV];
else process.env[REGISTRY_ENV] = savedRegistry;

const statusToolText = await fake.tools.get('dsh_restart_status').execute();
check('工具 dsh_restart_status: 输出含 mechanism 与 plan', statusToolText.includes('mechanism:') && statusToolText.includes('plan:'));
const cancelToolText = await fake.tools.get('dsh_restart_cancel').execute();
check('工具 dsh_restart_cancel: 输出含 scheduled 行', cancelToolText.includes('scheduled:'));

// 强制立即重启那条路只在「本探针不在 systemd 服务里」时才敢测：在真服务里跑它会真的重启 dsh。
if (snapshot.supported === false) {
	const forced = await callRoute(fake.routes, ROUTE_RESTART, {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: '{"force":true}'
	});
	equal('route restart: 非 systemd 上 force 也拒绝 → 501', forced.statusCode, 501);
	equal('route restart: 501 码为 unsupported-host', JSON.parse(forced.body).code, 'unsupported-host');
}
// 收摊前抓一份「网关确实挂着工具」的证据，再验卸载把工具**注销干净**。
// 这是 0.10 的开关带来的真变化：以前 registerTools 不挂 effect，插件卸载后工具还在表里。
const beforeSweepCount = fake.tools.size;
for (const disposer of fake.disposers) disposer(); // 收摊：清掉空闲计时器 + 注销工具
equal('卸载: 收摊前确实挂着三个工具', beforeSweepCount, 3);
equal('卸载: 三个工具都被注销（不留悬空注册）', fake.tools.size, 0);

// #endregion

// #region 8. 浏览器半边冒烟：假 React + 假 window，把组件树搭出来（不需要浏览器）


/** 假 React：只要能建元素、能过 hooks，就足以把组件调一遍。 */
const fakeReact = {
	createElement: (type, props, ...children) => ({ type, props: props ?? {}, children }),
	useState: (initial) => [typeof initial === 'function' ? initial() : initial, () => {}],
	useEffect: () => {},
	useCallback: (fn) => fn,
	useRef: (initial) => ({ current: initial }),
	// 模型那格读官方目录 store 用它：假实现就是「订阅一次（忽略）+ 读快照」。
	useSyncExternalStore: (_subscribe, getSnapshot) => (typeof getSnapshot === 'function' ? getSnapshot() : null)
};

/**
 * 假 DOM：够跑 installStyles / applySize，也够把「logo 下面的机器名」这段 DOM 注入测出来。
 * 只实现用到的那点选择器（`[data-window-drag]` / `svg` / `button` / `[aria-hidden="true"]`）。
 */
function createFakeDom() {
	let sequence = 0;
	/**
	 * 造一个元素。`namespace` 照真实 DOM 的区分：
	 * - 省略（走 `createElement`）＝ HTML 命名空间；
	 * - 传 SVG 命名空间（走 `createElementNS`）＝ SVG 元素。
	 * 假 DOM 不渲染，但**记下命名空间**：2026-11-11 那个「按钮在、图标全空」的 bug 正是
	 * 用 `createElement('svg')` 造出 HTML 元素 —— 探针以前不看这一点，所以全绿而界面空白。
	 * @param tagName - 标签名。
	 * @param namespace - 命名空间；省略 = HTML。
	 */
	const makeElement = (tagName, namespace = null) => {
		const element = {
			id: ++sequence,
			tagName: String(tagName).toUpperCase(),
			// 真浏览器的 `namespaceURI`：HTML 元素是 XHTML，SVG 元素是 SVG 命名空间。
			namespaceURI: namespace === null ? 'http://www.w3.org/1999/xhtml' : namespace,
			attributes: new Map(),
			children: [],
			parent: null,
			textContent: '',
			className: '',
			dataset: {},
			/** 几何/滚动：默认全是 0（「没有几何信息」那条路）。假树会按需挂上真实值。 */
			rect: null,
			rectOf: null,
			overflowY: 'visible',
			scrollTop: 0,
			scrollHeight: 0,
			clientHeight: 0,
			style: { setProperty() {}, removeProperty() {} },
			/** 点击记录：树工具测试用它断言「点了官方行本身」（onToggle 的唯一入口）。 */
			clicks: [],
			/** 滚动记录：定位命中时调 scrollIntoView，断言「真的滚过去了」。 */
			scrolled: [],
			// 语义同浏览器：只要在文档树里（body 及其后代）就算 connected。
			// 注意别写成「一路走到根再比对 body」——body 的父是 documentElement，那样永远是 false。
			get isConnected() {
				let cursor = element;
				while (cursor !== null) {
					if (cursor === document.body) return true;
					cursor = cursor.parent;
				}
				return false;
			},
			get nextElementSibling() {
				if (element.parent === null) return null;
				const index = element.parent.children.indexOf(element);
				return index === -1 ? null : (element.parent.children[index + 1] ?? null);
			},
			get parentElement() {
				return element.parent;
			},
			setAttribute(name, value) {
				element.attributes.set(name, String(value));
			},
			getAttribute(name) {
				return element.attributes.has(name) ? element.attributes.get(name) : null;
			},
			hasAttribute(name) {
				return element.attributes.has(name);
			},
			appendChild(child) {
				child.parent = element;
				element.children.push(child);
				return child;
			},
			append(...children) {
				for (const child of children) element.appendChild(child);
			},
			insertAdjacentElement(position, child) {
				if (position !== 'afterend' || element.parent === null) return null;
				const index = element.parent.children.indexOf(element);
				child.parent = element.parent;
				element.parent.children.splice(index + 1, 0, child);
				return child;
			},
			remove() {
				if (element.parent === null) return;
				const index = element.parent.children.indexOf(element);
				if (index !== -1) element.parent.children.splice(index, 1);
				element.parent = null;
			},
			matches(selector) {
				// 通用标签选择器：'svg'/'path'/'button' 等一律按 tagName 大写比对
				// （不能只写死 'svg'/'button'，图标里的 path 就是踩过的坑）。
				if (/^[a-z][a-z0-9-]*$/iu.test(selector)) return element.tagName === selector.toUpperCase();
				if (selector === '[data-window-drag]') return element.hasAttribute('data-window-drag');
				if (selector === '[aria-hidden="true"]') return element.getAttribute('aria-hidden') === 'true';
				// 复合属性选择器：[a="1"][b="2"] 或 tag[a="1"]：逐组判（树工具定位会连写两个）。
				const attrGroups = /(?:\[[A-Za-z0-9_-]+(?:\^)?="[^"]*"\])+/u.exec(selector);
				if (attrGroups !== null) {
					const prefix = selector.slice(0, attrGroups.index);
					if (prefix !== '' && !/^[a-z][a-z0-9-]*$/iu.test(prefix)) {
						// 前缀不是简单 tag：这条分支处理不了，交给后面的规则。
					} else {
						if (prefix !== '' && element.tagName !== prefix.toUpperCase()) return false;
						const parts = attrGroups[0].match(/\[[A-Za-z0-9_-]+(?:\^)?="[^"]*"\]/gu) ?? [];
						const rest = selector.slice(attrGroups.index + attrGroups[0].length);
						for (const part of parts) {
							const attr = /^\[([A-Za-z0-9_-]+)(\^)?="([^"]*)"\]$/u.exec(part);
							if (attr === null) continue;
							const value = element.getAttribute(attr[1]);
							if (value === null) return false;
							if (attr[2] === '^') { if (!value.startsWith(attr[3])) return false; }
							else if (value !== attr[3]) return false;
						}
						return rest === '' ? true : element.matches(rest);
					}
				}
				const classContains = /^\[class\*="([^"]+)"\]$/u.exec(selector);
				if (classContains !== null) return String(element.className).includes(classContains[1]);
				// 裸属性选择器（`[data-row-key]`）：只判存在，不判值。
				const bareAttr = /^\[([A-Za-z0-9_-]+)\]$/u.exec(selector);
				if (bareAttr !== null) return element.hasAttribute(bareAttr[1]);
				if (selector.startsWith('.')) return String(element.className).split(/\s+/u).includes(selector.slice(1));
				return false;
			},
			/** 点击：记录 + 触发 onclick（真浏览器的 .click() 会派发 onClick，假 DOM 模拟这一段）。 */
			click() {
				element.clicks.push({ key: element.getAttribute('data-row-key') });
				if (typeof element.onclick === 'function') element.onclick();
			},
			/** 滚动：**记录传入的 options**（定位按钮必须说 `block:'center'`，不能是 `nearest`）。 */
			scrollIntoView(options) {
				element.scrolled.push(options === undefined ? null : options);
			},
			/** 视口几何：默认 0×0（没几何信息的路走「退回 scrollIntoView」那条）。
			 *  假树会给滚动容器和行挂上真实几何（见 `__buildWorkspaceTree` 的 `scroll` 选项）。 */
			getBoundingClientRect() {
				if (typeof element.rectOf === 'function') {
					const dynamic = element.rectOf();
					return {
						top: dynamic.top,
						height: dynamic.height,
						bottom: dynamic.top + dynamic.height,
						left: 0,
						right: 0,
						width: 0
					};
				}
				const rect = element.rect;
				if (rect === null || rect === undefined) {
					return { top: 0, height: 0, bottom: 0, left: 0, right: 0, width: 0 };
				}
				return {
					top: rect.top,
					height: rect.height,
					bottom: rect.top + rect.height,
					left: 0,
					right: 0,
					width: 0
				};
			},
			querySelectorAll(selector) {
				const found = [];
				const walk = (current) => {
					for (const child of current.children) {
						if (child.matches(selector)) found.push(child);
						walk(child);
					}
				};
				walk(element);
				return found;
			},
			querySelector(selector) {
				return element.querySelectorAll(selector)[0] ?? null;
			}
		};
		return element;
	};

	const document = {
		documentElement: makeElement('html'),
		head: makeElement('head'),
		// 官方 index.html 的静态标题：`<title>DeepSeek Harness</title>`。
		// tab title 的修饰只读写 `document.title`，假 DOM 给它一个字符串就够。
		title: 'DeepSeek Harness',
		createElement: (tagName) => makeElement(tagName),
		// 真 DOM 有这个方法；SVG 图标必须经它才能拿到正确命名空间（约束 30）。
		createElementNS: (namespace, tagName) => makeElement(tagName, namespace),
		querySelector: (selector) => document.head.querySelector(selector) ?? document.body.querySelector(selector),
		querySelectorAll: (selector) => [...document.head.querySelectorAll(selector), ...document.body.querySelectorAll(selector)],
		addEventListener() {},
		removeEventListener() {}
	};
	document.body = makeElement('body');
	document.head.parent = document.documentElement;
	document.body.parent = document.documentElement;
	/**
	 * 造一个「品牌行」，**照真实结构**：`<hash>_logoRow` + data-window-drag，里面有品牌身份
	 * （`_brandIdentity` 含 `_brandMark`/`_brandName`），**并且有一个收起/展开按钮** ——
	 * 2026-10-17 的 bug 正是「按不含 button 筛」把自己排除了，这里必须留着这个按钮当回归。
	 */
	document.__brandRow = (() => {
		const row = makeElement('div');
		row.className = 'Xa_logoRow';
		row.setAttribute('data-window-drag', 'true');
		const identity = makeElement('span');
		identity.className = 'Xa_brandIdentity';
		identity.setAttribute('aria-hidden', 'true');
		const mark = makeElement('span');
		mark.className = 'Xa_brandMark';
		mark.appendChild(makeElement('svg'));
		const name = makeElement('span');
		name.className = 'Xa_brandName';
		identity.appendChild(mark);
		identity.appendChild(name);
		row.appendChild(identity);
		const toggle = makeElement('button');
		toggle.className = 'Xa_toggle';
		toggle.appendChild(makeElement('svg'));
		row.appendChild(toggle);
		document.body.appendChild(row);
		return row;
	})();
	/** 造一个「topStrip」：也有 data-window-drag，但里面是按钮（用来验证锚点不会选错）。 */
	document.__topStrip = (() => {
		const strip = makeElement('div');
		strip.className = 'Xa_topStrip';
		strip.setAttribute('data-window-drag', 'true');
		const toggle = makeElement('button');
		toggle.appendChild(makeElement('svg'));
		strip.appendChild(toggle);
		document.body.appendChild(strip);
		return strip;
	})();

	/**
	 * 造一棵「工作区树」，**照官方 `dsh-client-ui-workspace` 的结构**（宽屏态）：
	 *
	 * ```
	 * root(_root)
	 * └─ sectionHeader(_sectionHeader)
	 *    ├─ sectionLabel(_sectionLabel)
	 *    ├─ searchSlot(_searchSlot)          ← 树工具的锚点（类名后缀 bundle 唯一）
	 *    └─ headerActions(_headerActions)    ← 官方两枚按钮（max-width:60px）
	 * └─ listArea
	 *    └─ treeBody → list → groupSection(workspace:<key>, aria-expanded)
	 *       ├─ ProjectRowItem：含 _folderActive 图标标记（含当前会话的祖先才有）
	 *       └─ role=group → 子 groupSection / session 行(data-row-key=session:<id>, aria-selected)
	 * ```
	 *
	 * `options`：
	 * - `expanded`：`Map<groupKey, boolean>`，每个分组的展开态（默认 false）。
	 * - `marked`：`Set<groupKey>`，哪些分组带 `_folderActive` 标记（官方按 containsCurrent 打）。
	 * - `currentSession`：当前会话 id（对应的 session 行带 `aria-selected="true"`）；null = 无当前会话。
	 * - `sessions`：`Map<groupKey, sessionIds[]>`，每个分组下的会话（默认空）。
	 * - `onGroupClick`：分组行被点时的回调（模拟官方 onToggle：翻转 expanded 并决定子树渲染与否）。
	 *   返回 `boolean`：true = 现在是展开态（子树已挂回 DOM）。
	 * - `flat`：true = 不渲染任何分组行（扁平分组 / 搜索结果态），测「静默不画」。
	 * - `searching`：true = searchSlot 带 `_searchSlotExpanded`，测「搜索展开按钮组藏起来」。
	 *
	 * 树工具通过 `row.click()` 操作：真实浏览器里它会派发 onClick → 官方 onToggle；
	 * 假 DOM 的 click 直接调 onclick，由这里的回调模拟「展开 → 子树挂回 DOM / 收起 → 摘掉」。
	 */
	document.__buildWorkspaceTree = (options = {}) => {
		const expanded = options.expanded instanceof Map ? options.expanded : new Map();
		const marked = options.marked instanceof Set ? options.marked : new Set();
		const sessions = options.sessions instanceof Map ? options.sessions : new Map();
		const currentSession = options.currentSession ?? null;
		const onGroupClick = typeof options.onGroupClick === 'function' ? options.onGroupClick : null;
		const log = [];

		const root = makeElement('div');
		root.className = 'Bh_root';
		const header = makeElement('div');
		header.className = 'Bh_sectionHeader';
		const label = makeElement('span');
		label.className = 'Bh_sectionLabel';
		label.textContent = '工作区';
		const slot = makeElement('div');
		slot.className = options.searching === true ? 'Bh_searchSlot Bh_searchSlotExpanded' : 'Bh_searchSlot';
		const actions = makeElement('div');
		actions.className = 'Bh_headerActions';
		actions.appendChild(makeElement('button')).className = 'Bh_iconButton';
		actions.appendChild(makeElement('button')).className = 'Bh_iconButton';
		header.appendChild(label);
		header.appendChild(slot);
		header.appendChild(actions);

		const listArea = makeElement('div');
		listArea.className = 'Bh_listArea';
		const treeBody = makeElement('div');
		treeBody.className = 'Bh_treeBody';
		const list = makeElement('div');
		list.className = 'Bh_list';
		treeBody.appendChild(list);
		listArea.appendChild(treeBody);

		/**
		 * 滚动几何：给了 `options.scroll` 就把 `_list` 做成真滚动容器（`overflow-y:auto` +
		 * clientHeight/scrollHeight + 每行的视口位置按「行号 × 行高 − scrollTop」算）。
		 * 不给则保持 0 几何 —— 那条路走「没有几何信息 → 退回 scrollIntoView」的兜底。
		 * 定位按钮要判「滚到正中」，就必须有这套数字（没有它就永远只测得到兜底）。
		 */
		const scroll = options.scroll ?? null;
		const rowHeight = scroll === null ? 0 : (scroll.rowHeight ?? 24);
		const rowPadTop = scroll === null ? 0 : (scroll.paddingTop ?? 0);
		if (scroll !== null) {
			list.overflowY = 'auto';
			list.rect = { top: scroll.boxTop ?? 0, height: scroll.boxHeight };
			list.clientHeight = scroll.boxHeight;
			list.scrollHeight = scroll.contentHeight ?? scroll.boxHeight * 3;
			list.scrollTop = scroll.initialScrollTop ?? 0;
		}
		/** 给一行挂上「按当前 scrollTop 算出的视口位置」（行号按 list 内的文档顺序数）。 */
		const attachGeometry = (row) => {
			if (scroll === null) return;
			row.rectOf = () => {
				const rows = list.querySelectorAll('[data-row-key]');
				const index = rows.indexOf(row);
				const offset = rowPadTop + Math.max(0, index) * rowHeight;
				return { top: list.rect.top + offset - list.scrollTop, height: rowHeight };
			};
		};

		/**
		 * 造一个分组行并**按展开态决定子树是否挂进 DOM**（照官方
		 * `group.expanded ? children.map(...) : []`）。
		 * @param {string} key 分组键（row key = `workspace:<key>`）
		 * @param {string[]} childrenKeys 子分组键
		 */
		const buildGroup = (key, childrenKeys = []) => {
			const section = makeElement('div');
			section.className = 'Bh_groupSection';
			const row = makeElement('div');
			row.setAttribute('data-row-key', 'workspace:' + key);
			row.setAttribute('role', 'treeitem');
			row.setAttribute('aria-expanded', String(expanded.get(key) === true));
			const folder = makeElement('span');
			folder.className = marked.has(key) ? 'Bh_slot Bh_folder Bh_folderActive' : 'Bh_slot Bh_folder';
			const text = makeElement('span');
			text.className = 'Bh_projectText';
			text.textContent = '分组' + key;
			row.appendChild(folder);
			row.appendChild(text);
			section.appendChild(row);
			// 官方行本身的 onClick = onToggle：翻转 expanded + 收起时 dropWatermarks。
			// 假树里由回调决定「子树挂回 / 摘掉」，并记录每次点击供断言。
			row.onclick = () => {
				const next = !(expanded.get(key) === true);
				log.push({ key, next });
				if (onGroupClick !== null) onGroupClick(key, next);
				else expanded.set(key, next);
				row.setAttribute('aria-expanded', String(next));
				if (next) mountChildren();
				else section.querySelectorAll('[role="group"]').forEach((group) => group.remove());
			};
			/** 子树容器：只有展开时才挂（官方 childRows = group.expanded ? children : []）。 */
			const mountChildren = () => {
				if (section.querySelectorAll('[role="group"]').length > 0) return;
				const group = makeElement('div');
				group.setAttribute('role', 'group');
				for (const childKey of childrenKeys) group.appendChild(buildGroup(childKey, childTree.get(childKey) ?? []));
				for (const sessionId of sessions.get(key) ?? []) {
					const session = makeElement('div');
					session.setAttribute('data-row-key', 'session:' + sessionId);
					session.setAttribute('aria-selected', String(sessionId === currentSession));
					session.className = 'Bh_sessionRow';
					group.appendChild(session);
				}
				section.appendChild(group);
			};
			if (expanded.get(key) === true) mountChildren();
			return section;
		};

		/** 分组树形：parentKey -> [childKeys]。 */
		const childTree = options.tree instanceof Map ? options.tree : new Map();

		if (options.flat !== true) {
			// 根分组键固定为空串（官方根分组的 key 就是 ''），row key = 'workspace:'。
			for (const rootKey of options.roots ?? ['']) list.appendChild(buildGroup(rootKey, childTree.get(rootKey) ?? []));
		}
		// 树造好之后统一挂几何：行的视口位置按「当前 scrollTop」现算（滚动后旧值就该失效）。
		if (scroll !== null) {
			for (const row of list.querySelectorAll('[data-row-key]')) attachGeometry(row);
		}

		root.appendChild(header);
		root.appendChild(listArea);
		document.body.appendChild(root);
		return { root, header, slot, list, log };
	};
	return document;
}

const fakeDocument = createFakeDom();
fakeDocument.baseURI = 'http://localhost/';
// manifest link + apple-mobile-web-app-title：给 manifest 名字跟随机器名的测试用。
const fakeManifestLink = fakeDocument.createElement('link');
fakeManifestLink.setAttribute('rel', 'manifest');
fakeManifestLink.setAttribute('href', './manifest.webmanifest');
fakeDocument.head.appendChild(fakeManifestLink);
const fakeAppTitleMeta = fakeDocument.createElement('meta');
fakeAppTitleMeta.setAttribute('name', 'apple-mobile-web-app-title');
fakeAppTitleMeta.setAttribute('content', 'DSH');
fakeDocument.head.appendChild(fakeAppTitleMeta);
// manifest blob URL 桩：记录 createObjectURL/revokeObjectURL，供 manifest 名字跟随测试断言。
const blobUrls = [];
const revokedBlobUrls = [];
URL.createObjectURL = (blob) => {
	const url = 'blob:probe/' + (blobUrls.length + 1);
	blobUrls.push({ url, blob });
	return url;
};
URL.revokeObjectURL = (url) => {
	revokedBlobUrls.push(url);
};

/** 假 MutationObserver：只记录被观察，不真的回调（对齐靠定时器与显式调用）。 */
const observedTargets = [];
class FakeMutationObserver {
	constructor(callback) {
		this.callback = callback;
	}
	observe(target, options) {
		observedTargets.push({ target, options, observer: this });
	}
	disconnect() {
		this.disconnected = true;
	}
}
globalThis.MutationObserver = FakeMutationObserver;

/** 假 window：定时器被收集起来，探针可以手动触发或断言被清理。 */
const timers = { intervals: [], timeouts: [] };
const listeners = new Map();
// 注意：这里必须真的声明 storage。之前它没定义，于是所有走 localStorage 的分支
// （尺寸、重启排程记号、模型格开关）都靠 try/catch 兜住并静默退回默认值 ——
// 那条路等于没被测过。
const storage = new Map();
globalThis.window = {
	localStorage: {
		getItem: (key) => (storage.has(key) ? storage.get(key) : null),
		setItem: (key, value) => storage.set(key, String(value)),
		removeItem: (key) => storage.delete(key)
	},
	setInterval: (fn, ms) => {
		timers.intervals.push({ fn, ms });
		return timers.intervals.length;
	},
	clearInterval: (id) => {
		if (timers.intervals[id - 1] !== undefined) timers.intervals[id - 1] = null;
	},
	// 真执行（防抖靠它），但仍然记录，便于断言与清理；setInterval 只记录不触发。
	setTimeout: (fn, ms) => {
		const real = globalThis.setTimeout(fn, 0);
		timers.timeouts.push({ fn, ms, real, cleared: false });
		return real;
	},
	clearTimeout: (id) => {
		for (const entry of timers.timeouts) if (entry.real === id) entry.cleared = true;
		globalThis.clearTimeout(id);
	},
	addEventListener: (type, listener) => {
		const list = listeners.get(type) ?? [];
		list.push(listener);
		listeners.set(type, list);
	},
	removeEventListener: (type, listener) => {
		const list = listeners.get(type) ?? [];
		listeners.set(type, list.filter((entry) => entry !== listener));
	},
	dispatchEvent: (event) => {
		for (const listener of listeners.get(event.type) ?? []) listener(event);
	},
	confirm: () => true,
	/** 计算样式：只给滚动判定用（真浏览器有，假 DOM 得照做，否则「找可滚动祖先」全落空）。 */
	getComputedStyle: (target) => ({
		overflowY: target?.overflowY ?? 'visible',
		overflowX: 'visible'
	}),
	fetch: async () => ({ ok: false, status: 0, json: async () => null })
};
globalThis.CustomEvent = class CustomEvent {
	constructor(type, init) {
		this.type = type;
		this.detail = init === undefined ? null : init.detail;
	}
};
globalThis.document = fakeDocument;

/** 假 fetch：只认本插件那几条路由，用于让「机器名标签」真的跑起来。 */
const machineRouteState = { name: '测试机' };
/** 假 `/status` 的忙闲：探针改它 + 手动触发轮询，就能验「运行中」指示的出现/消失。 */
const statusRouteState = { busy: false, runningCount: 0, sessions: [], armed: false };
/** `/status` 请求记录：用来断言「常驻排程徽标的轮询在 apply 里就起了，不靠设置页」。 */
const statusRequests = [];
/** 假 `/setting-pro/version` 的载荷（可控，用来测 logo 上的更新箭头）与请求记录。 */
const versionRouteState = {
	payload: {
		current: '0.2.0-rc.2',
		currentSource: 'package',
		tags: [{ tag: 'latest', version: '0.2.0-rc.2' }, { tag: 'alpha', version: '0.2.1-alpha.5' }],
		channels: ['latest', 'alpha'],
		channel: 'auto',
		channelRequested: 'auto',
		channelMissing: false,
		newest: '0.2.1-alpha.5',
		newestTag: 'alpha',
		newer: { version: '0.2.1-alpha.5', tag: 'alpha', level: 'z' },
		upToDate: false,
		comparable: true,
		checkedAt: Date.now(),
		error: null
	}
};
const versionRequests = [];
globalThis.fetch = async (url) => {
	const target = String(url);
	const json = (payload) => ({
		ok: true,
		status: 200,
		headers: { get: () => 'application/json; charset=utf-8' },
		json: async () => payload
	});
	if (target.startsWith('/setting-pro/machine')) return json({ name: machineRouteState.name, path: '/tmp/x/setting-pro.json', error: null, maxLength: 64 });
	if (target.startsWith('/setting-pro/status')) {
		statusRequests.push(target);
		return json({
			supported: false,
			machineName: machineRouteState.name,
			busy: statusRouteState.busy,
			runningCount: statusRouteState.runningCount,
			runningSessions: statusRouteState.sessions,
			armed: statusRouteState.armed
		});
	}
	if (target.startsWith('/setting-pro/version')) {
		// 记下请求 URL：要断言「切通道会把 channel 带上、默认 auto 不脏 URL」。
		versionRequests.push(String(target));
		return json(versionRouteState.payload);
	}
	if (target.includes('manifest.webmanifest')) {
		return json({
			name: 'DeepSeek Harness',
			short_name: 'DSH',
			start_url: './',
			scope: './',
			display: 'standalone',
			background_color: '#ffffff',
			theme_color: '#ffffff',
			icons: [
				{ src: 'icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
				{ src: 'icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
				{ src: 'icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' }
			]
		});
	}
	return { ok: false, status: 404, headers: { get: () => 'text/html' }, json: async () => null };
};

let clientDefinition = null;
globalThis.window.__ModuleLoader__ = {
	load: (definition) => {
		clientDefinition = definition;
	}
};
// client.js 是手写 bundle：加载时只调用 window.__ModuleLoader__.load，不开副作用。
const clientSource = readFileSync(new URL('./client.js', import.meta.url), 'utf8');
new Function(clientSource)();

check('client.js: 通过 __ModuleLoader__ 注册了自己', clientDefinition !== null && clientDefinition.id === '@dongasai/dsh-setting-pro');
const clientModule = clientDefinition.factory((spec) => {
	if (spec === 'react') return fakeReact;
	throw new Error('client.js require 了预期外的包：' + spec);
});
deepEqual('client.js: inject 声明 slots / locale / layout', clientModule.inject, ['slots', 'locale', 'layout']);

/** 假槽位表：记录每次 register（含 priority），并支持卸载。 */
function createFakeSlots(options = {}) {
	const registrations = [];
	const disposed = [];
	const pending = [];
	const slots = {
		registrations,
		disposed,
		pending,
		// deferInject：模拟「槽位还没声明」的官方语义 —— inject 先不跑回调，等 declare() 那一刻
		// 才跑（官方 notifyDeclaration 是裸循环、不隔离异常，所以回调自己必须兜住错误）。
		inject: (name, callback) => {
			if (options.deferInject === true) {
				pending.push({ name, callback });
				return () => {};
			}
			return callback();
		},
		declare: () => {
			let escaped = null;
			for (const item of pending.splice(0, pending.length)) {
				try {
					item.callback();
				} catch (error) {
					escaped = error;
				}
			}
			return escaped;
		},
		register: (registrationOptions, component) => {
			// 模拟「品牌区占位失败」：只对 sidebar.brand.* 抛，用来验 DOM 兜底那条路。
			if (options.failBrand === true && String(registrationOptions.name).startsWith('sidebar.brand.')) {
				throw new Error('single slot "' + registrationOptions.name + '" already has a registration at priority 0');
			}
			// 模拟「那一行的槽位挂不上」：注册抛错必须被我们自己兜住（官方通知循环不隔离异常）。
			if (options.failDock === true && registrationOptions.name === 'conversation.composer.dock') {
				throw new Error('slot "conversation.composer.dock" is not declared');
			}
			const entry = { options: registrationOptions, component, disposed: false };
			registrations.push(entry);
			return () => {
				entry.disposed = true;
				disposed.push(entry);
			};
		}
	};
	return slots;
}

const dictionaries = new Map();
const clientDisposers = [];
const fakeSlots = createFakeSlots();
clientModule.apply({
	effect: (fn) => {
		const disposer = fn();
		if (typeof disposer === 'function') clientDisposers.push(disposer);
		return disposer;
	},
	locale: {
		register: (ns, dict) => {
			dictionaries.set(ns, dict);
			return () => {};
		},
		// 官方约定：register(NS, { zh, en }) 由 locale 服务按当前语言取；假实现固定取 zh，
		// 但要认这个两层形状 —— 否则 t('runLabel') 会去找 DICT.runLabel 而报 MISSING。
		bind: (ns) => (key) => {
			const dict = dictionaries.get(ns) ?? {};
			const table = dict.zh !== undefined && typeof dict.zh === 'object' ? dict.zh : dict;
			return Object.prototype.hasOwnProperty.call(table, key) ? table[key] : 'MISSING:' + key;
		}
	},
	slots: fakeSlots
});

const settingsRegistration = fakeSlots.registrations.find((entry) => entry.options.name === 'settings.section') ?? null;
check('client.js: 注册了 settings.section', settingsRegistration !== null);
equal('client.js: 页 id 仍是 advanced', settingsRegistration === null ? null : settingsRegistration.options.id, 'advanced');
equal('client.js: 排序仍是 50', settingsRegistration === null ? null : settingsRegistration.options.order, 50);
check('client.js: label 是 thunk（语言切换即时跟上）', settingsRegistration !== null && typeof settingsRegistration.options.label === 'function');
check('client.js: 字典注册为 dsh-setting-pro', dictionaries.has('dsh-setting-pro'));

// —— 品牌区顶替（官方 priority 0 → 我们用 -1 压过它）——
const MACHINE_EVENT = 'dsh-setting-pro:machine-name';
check('机器名: 事件名与 client.js 一致', clientSource.includes(MACHINE_EVENT));
check('机器名: 用了官方 priority 机制（不是抢 DOM）', clientSource.includes('BRAND_PRIORITY = -1'));
await new Promise((resolve) => setTimeout(resolve, 0)); // 等名字来源那次 fetch 落进 store
const brandEntries = () => fakeSlots.registrations.filter((entry) => String(entry.options.name).startsWith('sidebar.brand.'));
equal('品牌区: 有名字时占两个槽（mark + name）', brandEntries().length, 2);
check('品牌区: 两个占位都带 priority -1', brandEntries().every((entry) => entry.options.priority === -1));
deepEqual('品牌区: 占的是 mark 与 name', brandEntries().map((entry) => entry.options.name).sort(),
	['sidebar.brand.mark', 'sidebar.brand.name']);
const brandNameEntry = brandEntries().find((entry) => entry.options.name === 'sidebar.brand.name');
const brandMarkEntry = brandEntries().find((entry) => entry.options.name === 'sidebar.brand.mark');
const brandNameTree = brandNameEntry === undefined ? null : brandNameEntry.component();
equal('品牌区: 正文渲染出机器名', brandNameTree === null ? null : brandNameTree.children[0], '测试机');
equal('品牌区: 标记渲染为空（logo 让位给名字）', brandMarkEntry === undefined ? 'missing' : brandMarkEntry.component(), null);
// 字号是纯 CSS（注入的字符串），假 DOM 不看样式，渲染层测不到 —— 用源码断言钉住用户
// 明确要过的两个值（2026-10-18：机器名 20px、状态 chip 16px）。行高也被钉住：
// 官方 _brandName / _brandIdentity 都写死 height:24px，行高给超了会把那一行撑变形。
check('品牌区: 机器名字号 20px（用户指定）', /\.dspro_brandName\{[^}]*font-size:20px/.test(clientSource));
// min-width:0 不是装饰：flex 项默认 min-width:auto 会拒绝收缩到内容以下，
// 那时 ellipsis 不生效、浏览器从 logoRow 的 overflow 端裁掉**名字开头**。
check('品牌区: 机器名允许收缩（min-width:0 + shrink 1），否则长名字会被裁头而不是省略号',
	/\.dspro_brandName\{[^}]*min-width:0[^}]*flex:0 1 auto/.test(clientSource));
check('品牌区: 机器名行高不超过官方 24px 行盒', /\.dspro_brandName\{[^}]*line-height:24px/.test(clientSource));
const findLabel = () => fakeDocument.body.querySelectorAll('.dspro_machine')[0] ?? null;
check('品牌区: 顶替成功时不再画 DOM 兜底那一行（避免重复）', findLabel() === null);

// —— 浏览器 tab 的 title：机器名顶掉官方产品名（2026-11-01 用户要的格式）——
// 官方 DocumentTitle 按会话切换重写 document.title，所以我们订阅 store + 常驻轮询重贴；
// 假 window 的 setInterval 只记录不触发，这里手动调 sync() 模拟「官方刚重写完」。
const titleOf = () => fakeDocument.title;
equal('tab title: 进页面后机器名顶掉产品名', titleOf(), '测试机');
fakeDocument.title = '会话甲 — DeepSeek Harness';
clientModule.probe.tabTitle.sync();
equal('tab title: 官方重写后只顶掉产品名那一段', titleOf(), '会话甲 — 测试机');
fakeDocument.title = 'DeepSeek Harness';
clientModule.probe.tabTitle.sync();
equal('tab title: 无会话时整个换成机器名', titleOf(), '测试机');
// 名字里带「 — 」：重贴只认最后一个分隔符，名字本身不能被当成产品名再顶一遍。
window.dispatchEvent(new CustomEvent(MACHINE_EVENT, { detail: { name: '一号 — 测试机' } }));
equal('tab title: 换成带破折号的名字', titleOf(), '一号 — 测试机');
fakeDocument.title = '会话乙 — DeepSeek Harness';
clientModule.probe.tabTitle.sync();
equal('tab title: 名字含「 — 」时完整保留（只顶最后一段）', titleOf(), '会话乙 — 一号 — 测试机');
// 轮询空转（官方没动）不能把名字越叠越多
clientModule.probe.tabTitle.sync();
clientModule.probe.tabTitle.sync();
equal('tab title: 重复 sync 不重复修饰', titleOf(), '会话乙 — 一号 — 测试机');
check('tab title: 常驻轮询挂在 apply（2s 间隔）且 effect 名在',
	/TITLE_POLL_MS = 2000/.test(clientSource)
	&& /setting-pro: browser tab title uses the machine name/.test(clientSource));
check('tab title: 头部注释写了「没名字不写 title」这一条',
	clientSource.includes('没机器名：**不写 title**'));

// —— Web App Manifest：Edge「安装为应用/创建快捷方式」读 manifest，不读 document.title ——
// manifest 的 patch 是异步的（fetch 原始 manifest → 打补丁 → blob URL），等几轮让它落地。
await new Promise((resolve) => setTimeout(resolve, 0));
await new Promise((resolve) => setTimeout(resolve, 0));
await new Promise((resolve) => setTimeout(resolve, 0));
const manifestHref = () => fakeManifestLink.getAttribute('href');
const manifestBlob = () => blobUrls.find((entry) => entry.url === manifestHref());
check('manifest: 有机器名时 link href 变成 blob URL', String(manifestHref()).startsWith('blob:probe/'));
equal('manifest: apple-mobile-web-app-title 跟着机器名', fakeAppTitleMeta.getAttribute('content'), '一号 — 测试机');
{
	const entry = manifestBlob();
	const text = entry === undefined ? '{}' : await entry.blob.text();
	const json = JSON.parse(text);
	equal('manifest: name 跟着机器名', json.name, '一号 — 测试机');
	equal('manifest: short_name 跟着机器名', json.short_name, '一号 — 测试机');
	equal('manifest: start_url 绝对化（blob 基址下相对路径会坏）', json.start_url, new URL('./', document.baseURI || 'http://localhost/').href);
	equal('manifest: scope 绝对化', json.scope, new URL('./', document.baseURI || 'http://localhost/').href);
	check('manifest: icons src 绝对化', Array.isArray(json.icons) && json.icons.every((icon) => /^https?:\/\/|^file:\/\/\//u.test(String(icon.src))));
	equal('manifest: display 等其他字段保留', json.display, 'standalone');
}
check('manifest: effect 名在 apply 里', /setting-pro: web app manifest uses the machine name/.test(clientSource));
check('manifest: 探针柄暴露了 sync 与 href', clientModule.probe.manifest !== null
	&& typeof clientModule.probe.manifest.sync === 'function'
	&& typeof clientModule.probe.manifest.href === 'function');

// —— logo 上的「已排程重启」徽标（0.11.0 移除「运行中」后补回的排程专用提示）——
// 关键回归：设置页**一次都没渲染**（假 React 的 useEffect 是空操作），徽标也必须能出现 ——
// 排程状态由 apply 里那份常驻 `/status` 轮询带进来，不靠设置页那两份 2s 轮询。
const armBadge = () => fakeDocument.body.querySelectorAll('.dspro_armBadge')[0] ?? null;
const brandIdentityNode = fakeDocument.__brandRow.querySelector('[class*="_brandIdentity"]');
const updateArrowNode = () => fakeDocument.body.querySelectorAll('.dspro_update')[0] ?? null;
check('排程徽标: apply 里就拉了一次 /status（不依赖设置页）', statusRequests.length > 0);
check('排程徽标: 没排程时不画', armBadge() === null);

clientModule.probe.hostStatusStore.set({ armed: true, busy: false, quietMs: 4200, runningCount: 0 });
await new Promise((resolve) => setTimeout(resolve, 200)); // 等 120ms 防抖
const armedBadge = armBadge();
check('排程徽标: 排程时画在品牌身份之后', armedBadge !== null && brandIdentityNode !== null
	&& brandIdentityNode.nextElementSibling === armedBadge);
equal('排程徽标: 文案复用字典里的「已排程」', armedBadge === null ? null : armedBadge.textContent, '已排程');
check('排程徽标: 悬停给出「已静默 N 秒 / 10 秒」',
	armedBadge !== null && String(armedBadge.getAttribute('title')).includes('已静默 4 秒'));
check('排程徽标: 读屏也能拿到同一句说明',
	armedBadge !== null && armedBadge.getAttribute('aria-label') === armedBadge.getAttribute('title'));
check('排程徽标: 「有更新」箭头排在徽标后面（两个都在时不打架）',
	armBadge() !== null && updateArrowNode() !== null && armBadge().nextElementSibling === updateArrowNode());

// —— 更新箭头的三个等级（x=主版本 / y=次版本 / z=修订）——
// 用户要的显示：z 黄色单箭头；y 红色单箭头 + ✳；x 红色双箭头（上下叠）+ ✳。
// 等级来自 Host 的 `newer.level`；这里通过 versionStore 换载荷，走真实的 sync → 重画路径。
const arrowMark = (node) => node === null ? null : (node.querySelectorAll('.dspro_updateMark')[0] ?? null);
const arrowPaths = (node) => node === null ? [] : node.querySelectorAll('path');
const zArrow = updateArrowNode();
equal('更新箭头: z 级 data-level=z', zArrow === null ? null : zArrow.getAttribute('data-level'), 'z');
check('更新箭头: z 级是单箭头、不加 ✳ 徽标', arrowPaths(zArrow).length === 1 && arrowMark(zArrow) === null);
check('更新箭头: z 级悬停写明修订更新', zArrow !== null && String(zArrow.getAttribute('title')).includes('修订更新'));

versionRouteState.payload.current = '0.2.0';
versionRouteState.payload.newer = { version: '0.3.0', tag: 'latest', level: 'y' };
await clientModule.probe.versionStore.refresh(false);
await new Promise((resolve) => setTimeout(resolve, 200)); // 等 120ms 防抖
const yArrow = updateArrowNode();
equal('更新箭头: y 级 data-level=y', yArrow === null ? null : yArrow.getAttribute('data-level'), 'y');
check('更新箭头: y 级仍是单箭头 + ✳ 徽标', arrowPaths(yArrow).length === 1 && arrowMark(yArrow) !== null
	&& arrowMark(yArrow).textContent === '✳');
check('更新箭头: y 级悬停带提醒与小版本说明', yArrow !== null
	&& String(yArrow.getAttribute('title')).includes('✳ 提醒：')
	&& String(yArrow.getAttribute('title')).includes('小版本更新'));

versionRouteState.payload.newer = { version: '1.0.0', tag: 'latest', level: 'x' };
await clientModule.probe.versionStore.refresh(false);
await new Promise((resolve) => setTimeout(resolve, 200));
const xArrow = updateArrowNode();
equal('更新箭头: x 级 data-level=x', xArrow === null ? null : xArrow.getAttribute('data-level'), 'x');
check('更新箭头: x 级是双箭头（两个 path）+ ✳ 徽标', arrowPaths(xArrow).length === 2 && arrowMark(xArrow) !== null
	&& arrowMark(xArrow).textContent === '✳');
check('更新箭头: x 级悬停带提醒与大版本说明', xArrow !== null
	&& String(xArrow.getAttribute('title')).includes('✳ 提醒：')
	&& String(xArrow.getAttribute('title')).includes('大版本更新'));
check('更新箭头: 旧版 Host 没给 level 时退回 z（仍提示、不装成红色警告）',
	clientModule.probe.normalizeUpdateLevel(undefined) === 'z'
	&& clientModule.probe.updateAvailable({ current: '0.2.0', newer: { version: '0.3.0', tag: 'latest' } }).level === 'z');
check('更新箭头: 等级配色走主题 token（z=warn、y/x=error、✳=error，不写死色值）', (() => {
	const baseCss = /UPDATE_CLASS \+ '\{([^']*)'/.exec(clientSource)?.[1] ?? '';
	const levelCss = /UPDATE_CLASS \+ '\[data-level="y"\],\.' \+ UPDATE_CLASS \+ '\[data-level="x"\]\{([^']*)'/.exec(clientSource)?.[1] ?? '';
	const markCss = /UPDATE_MARK_CLASS \+ '\{([^']*)'/.exec(clientSource)?.[1] ?? '';
	return baseCss.includes('color:var(--dsw-alias-state-warn-primary)')
		&& levelCss.includes('color:var(--dsw-alias-state-error-primary)')
		&& markCss.includes('color:var(--dsw-alias-state-error-primary)')
		&& !/#[0-9a-f]{3,8}/iu.test(baseCss + levelCss + markCss);
})());
check('更新箭头: 双箭头/单箭头仍走 createSvg（SVG 命名空间，约束 30）',
	clientSource.includes("function buildUpdateArrow(level)")
	&& clientSource.includes("const svg = createSvg('svg')")
	&& !/createElement\('path'\)/u.test(clientSource.split('\n').filter((line) => !/^\s*(\/\/|\*)/u.test(line)).join('\n')));

// 还原成初始载荷，免得后面的检查读到「1.0.0 有更新」
versionRouteState.payload.current = '0.2.0-rc.2';
versionRouteState.payload.newer = { version: '0.2.1-alpha.5', tag: 'alpha', level: 'z' };
await clientModule.probe.versionStore.refresh(false);
await new Promise((resolve) => setTimeout(resolve, 200));

clientModule.probe.hostStatusStore.set({ armed: true, busy: true, quietMs: 0, runningCount: 2 });
await new Promise((resolve) => setTimeout(resolve, 200));
check('排程徽标: 忙时悬停换成「仍有 N 个会话」',
	armBadge() !== null && String(armBadge().getAttribute('title')).includes('仍有 2 个会话'));

clientModule.probe.hostStatusStore.set(null);
await new Promise((resolve) => setTimeout(resolve, 200));
check('排程徽标: 状态未知（null）时不画，也不凭空吓人', armBadge() === null);

clientModule.probe.hostStatusStore.set({ armed: false, busy: false, quietMs: 0, runningCount: 0 });
await new Promise((resolve) => setTimeout(resolve, 200));
check('排程徽标: 取消排程后撤掉', armBadge() === null);
check('排程徽标: 常驻轮询挂在 apply（注释与 effect 名都在）',
	/setting-pro: host status source \(scheduled-restart badge\)/.test(clientSource));
// CSS 是拼出来的（`'.' + ARM_CLASS + '{…'`），源码里没有整段 `.dspro_armBadge{…}`，
// 所以先把那一段属性串抓出来再断言（别用字面量正则，会永远匹配不上）。
const armCssMatch = /ARM_CLASS \+ '\{([^']*)'/.exec(clientSource);
const armCssText = armCssMatch === null ? '' : armCssMatch[1];
check('排程徽标: 用主题 warn token（不写死色值）',
	armCssText.includes('background:var(--dsw-alias-state-warn-tertiary)')
	&& armCssText.includes('color:var(--dsw-alias-state-warn-primary)')
	&& !/#[0-9a-f]{3,8}/iu.test(armCssText));
check('排程徽标: 11px / 16px 行高，不撑破官方 24px 品牌行',
	armCssText.includes('font-size:11px') && armCssText.includes('line-height:16px'));

// 清空名字 → 占位撤掉，官方 logo 回来
machineRouteState.name = '';
window.dispatchEvent(new CustomEvent(MACHINE_EVENT, { detail: { name: '' } }));
check('品牌区: 清空名字后两个占位都被卸载', brandEntries().length === 2 && brandEntries().every((entry) => entry.disposed));
check('品牌区: 卸载后不再插 DOM 兜底', findLabel() === null);
equal('tab title: 清空名字后恢复官方原文', titleOf(), '会话乙 — DeepSeek Harness');
equal('manifest: 清空名字后恢复原始 href', manifestHref(), './manifest.webmanifest');
equal('manifest: 清空名字后恢复原始 apple-mobile-web-app-title', fakeAppTitleMeta.getAttribute('content'), 'DSH');
check('manifest: 清空名字后旧 blob 已 revoke', revokedBlobUrls.length > 0);

// ⚠️ 这一行不能省：下一段（DOM 兜底）会换掉 `globalThis.document`，
// 而第一轮 apply 起的 30s 对齐定时器仍在跑 —— 不先收摊，它就会把节点重新插进新的假 DOM，
// 让「兜底: 卸载后节点撤掉」变成假失败（2026-10-19 删「运行中」代码时踩过一次）。
for (const disposer of clientDisposers) disposer();
check('卸载: 全部 effect 都能安全收摊', true);

// —— DOM 兜底那条路：让品牌占位失败，名字应退回 logo 下面 ——
const fallbackDocument = createFakeDom();
globalThis.document = fallbackDocument;
machineRouteState.name = '兜底机';
const fallbackDisposers = [];
const fallbackSlots = createFakeSlots({ failBrand: true });
clientModule.apply({
	effect: (fn) => {
		const disposer = fn();
		if (typeof disposer === 'function') fallbackDisposers.push(disposer);
		return disposer;
	},
	locale: { register: () => () => {}, bind: () => (key) => key },
	slots: fallbackSlots
});
await new Promise((resolve) => setTimeout(resolve, 0));
await new Promise((resolve) => setTimeout(resolve, 0));
const fallbackLabel = () => fallbackDocument.body.querySelectorAll('.dspro_machine')[0] ?? null;
equal('tab title: 第二轮 apply 也贴了（与品牌区机制无关）', fallbackDocument.title, '兜底机');
const fallbackNode = fallbackLabel();
check('兜底: 品牌占位失败时插到品牌行之后', fallbackNode !== null && fallbackDocument.__brandRow.nextElementSibling === fallbackNode);
check('兜底: 没插到 topStrip（锚点没选错）', fallbackDocument.__topStrip.nextElementSibling !== fallbackNode);
equal('兜底: 文案来自 Host', fallbackNode === null ? null : fallbackNode.textContent, '兜底机');
check('兜底: 名字只走 textContent（不是 innerHTML）', clientSource.includes('nameNode.textContent = name') && !clientSource.includes('innerHTML'));
check('兜底: 装了 MutationObserver 重新对齐', observedTargets.length > 0);
check('兜底: 回归 —— logo 行里有 button 也要能命中（2026-10-17 的 bug）',
	fallbackDocument.__brandRow.querySelector('button') !== null && fallbackNode !== null);
window.dispatchEvent(new CustomEvent(MACHINE_EVENT, { detail: { name: '<b>注入</b>' } }));
await new Promise((resolve) => setTimeout(resolve, 200)); // 等标签那边的 120ms 防抖
equal('兜底: 改名即时更新（当文本处理）', fallbackLabel() === null ? null : fallbackLabel().textContent, '<b>注入</b>');
for (const disposer of fallbackDisposers) disposer();
check('兜底: 卸载后节点撤掉', fallbackLabel() === null);
equal('tab title: 卸载后恢复官方 title', fallbackDocument.title, 'DeepSeek Harness');
globalThis.document = fakeDocument;

const dict = dictionaries.get('dsh-setting-pro');
deepEqual('字典: zh 与 en 的键完全一致', Object.keys(dict.zh).sort(), Object.keys(dict.en).sort());

const texts = [];
/** 浅渲染：遇到函数组件就调用它（hooks 是假的），把文本收集出来。 */
function renderNode(node) {
	if (node === null || node === undefined || typeof node !== 'object') {
		if (typeof node === 'string') texts.push(node);
		return;
	}
	if (Array.isArray(node)) {
		for (const child of node) renderNode(child);
		return;
	}
	if (typeof node.type === 'function') {
		renderNode(node.type(node.props ?? {}));
		return;
	}
	for (const child of node.children ?? []) renderNode(child);
}

const bound = (locale) => (key) => dict[locale][key];
/**
 * 三个分区各渲染一遍。tab 状态走 store：假 React 的 `useState` setter 是空操作（切不动），
 * 而 `useSyncExternalStore` 会真的调 `get`，所以 set 之后 component() 就渲染对应分区。
 * `texts` 保持三分区**并集**（原有断言照旧成立）；`textsByTab` 分开存，用来断言隔离性。
 */
const textsByTab = { ui: [], host: [], agent: [] };
for (const tabKey of ['ui', 'host', 'agent']) {
	clientModule.probe.settingsTabStore.set(tabKey);
	for (const locale of ['zh', 'en']) {
		let tree = null;
		try {
			tree = settingsRegistration.component({ t: bound(locale) });
		} catch (error) {
			check('组件渲染（' + locale + ' / ' + tabKey + '）不抛错', false, String(error && error.message ? error.message : error));
		}
		if (tree === null) continue;
		const before = texts.length;
		renderNode(tree);
		textsByTab[tabKey].push(...texts.slice(before).filter((item) => typeof item === 'string'));
	}
}
clientModule.probe.settingsTabStore.set('ui');

check('组件树: 渲染出了「Host 运维」标题', texts.includes(dict.zh.opsHeading));
check('组件树: 渲染出了「DSH 版本」标题', texts.includes(dict.zh.versionHeading));
check('组件树: 渲染出了「输入框下方那一行」标题', texts.includes(dict.zh.modelGroupTitle));
check('组件树: Host 运维里有「开放给 agent」那一行', texts.includes(dict.zh.agentToolsTitle));
check('组件树: 还没读到状态时那行说「不知道」（不说「未开放」）', texts.includes(dict.zh.agentToolsUnknown));
check('组件树: 三个运维动作标签齐全', texts.includes(dict.zh.restartAction) && texts.includes(dict.zh.scheduleAction) && texts.includes(dict.zh.cancelAction));
check('组件树: 尺寸三行仍在', texts.includes(dict.zh.widthTitle) && texts.includes(dict.zh.heightTitle) && texts.includes(dict.zh.resetTitle));
check('组件树: 没有缺失的字典键', !texts.some((text) => text.startsWith('MISSING:')));

// —— 分区（UI / Host / Agent）——
// 归类只有一处真相 `tabOfBlock`；这里把每个块的归属钉死，以后加块必须显式选分区。
const { tabOfBlock, settingsTabStore, TABS: tabKeys } = clientModule.probe;
equal('分区: 尺寸归 UI', tabOfBlock('size'), 'ui');
equal('分区: 机器名字归 UI（值存 Host，但改的是左上角界面）', tabOfBlock('machineName'), 'ui');
equal('分区: 那一行的模型格归 UI（本机显示偏好）', tabOfBlock('modelPill'), 'ui');
equal('分区: Host 运维归 Host', tabOfBlock('ops'), 'host');
equal('分区: DSH 版本归 Host', tabOfBlock('version'), 'host');
equal('分区: 开放给 agent 归 Agent', tabOfBlock('agentTools'), 'agent');
equal('分区: 未知块默认落 Host（不会凭空冒出一个空分区）', tabOfBlock('nope'), 'host');
deepEqual('分区: 恰好三个', tabKeys, ['ui', 'host', 'agent']);

// 隔离性：每个分区的标题只出现在自己那一栏。
const tabHeadings = {
	ui: [dict.zh.widthTitle, dict.zh.machineTitle, dict.zh.modelGroupTitle],
	host: [dict.zh.opsHeading, dict.zh.versionHeading],
	agent: [dict.zh.agentHeading]
};
for (const [tabKey, headings] of Object.entries(tabHeadings)) {
	for (const heading of headings) {
		check('分区[' + tabKey + ']: 渲染出自己的块「' + heading + '」', textsByTab[tabKey].includes(heading));
	}
}
check('分区[ui]: 不含 Host 运维标题', !textsByTab.ui.includes(dict.zh.opsHeading));
check('分区[ui]: 不含 Agent 标题', !textsByTab.ui.includes(dict.zh.agentHeading));
check('分区[host]: 不含 Agent 标题（模型侧的东西不混进 Host）', !textsByTab.host.includes(dict.zh.agentHeading));
check('分区[host]: 不含尺寸行', !textsByTab.host.includes(dict.zh.widthTitle));
check('分区[agent]: 不含运维按钮（人点的动作不混进模型侧）', !textsByTab.agent.includes(dict.zh.restartAction));
check('分区[agent]: 有「开放给 agent」那一行', textsByTab.agent.includes(dict.zh.agentToolsTitle));
check('分区[agent]: 还没读到状态时那行说「不知道」', textsByTab.agent.includes(dict.zh.agentToolsUnknown));

// tab 条本身：三个按钮 + 选中态
check('分区: tab 条渲染出三个标签',
	texts.includes(dict.zh.tabUi) && texts.includes(dict.zh.tabHost) && texts.includes(dict.zh.tabAgent));
// tab 条的 a11y 属性在 props 上，`texts` 只收 children —— 得真的遍历渲染树看。
/** 切到某个分区后渲染一次，返回组件树。 */
const treeFor = (tabKey) => {
	settingsTabStore.set(tabKey);
	return settingsRegistration.component({ t: bound('zh') });
};
/** 从渲染树里找出 tablist 那一层（a11y 属性在 props 上，`texts` 只收 children）。 */
const findTablist = (node) => {
	const stack = [node];
	while (stack.length > 0) {
		const item = stack.pop();
		if (Array.isArray(item)) {
			stack.push(...item);
			continue;
		}
		if (item === null || typeof item !== 'object') continue;
		if (item.props !== undefined && item.props.role === 'tablist') return item;
		stack.push(...(item.children ?? []));
	}
	return null;
};
const tabTree = (() => {
	const rendered = treeFor('host');
	const stack = [rendered];
	while (stack.length > 0) {
		const node = stack.pop();
		if (Array.isArray(node)) {
			stack.push(...node);
			continue;
		}
		if (node === null || typeof node !== 'object') continue;
		if (node.props !== undefined && node.props.role === 'tablist') return node;
		stack.push(...(node.children ?? []));
	}
	return null;
})();
check('分区: 渲染出 role="tablist" 的容器', tabTree !== null);
if (tabTree !== null) {
	equal('分区: tablist 有 aria-label（读屏知道这是一组切换）', tabTree.props['aria-label'], dict.zh.tabsAria);
	const tabButtons = (tabTree.children ?? []).flat();
	equal('分区: tablist 里三个 tab', tabButtons.length, 3);
	check('分区: 每个 tab 都是 role=tab 且有 aria-selected',
		tabButtons.every((button) => button.props.role === 'tab'
			&& (button.props['aria-selected'] === 'true' || button.props['aria-selected'] === 'false')));
	// 选中态必须跟着 store 走（不是写死第一个）：换 store 值重渲染再比对。
	const selectedOf = (key) => {
		const list = findTablist(treeFor(key));
		if (list === null) return '';
		return (list.children ?? []).flat().map((b) => b.props['aria-selected']).join(',');
	};
	equal('分区: 选中态跟随 store（ui）', selectedOf('ui'), 'true,false,false');
	equal('分区: 选中态跟随 store（host）', selectedOf('host'), 'false,true,false');
	equal('分区: 选中态跟随 store（agent）', selectedOf('agent'), 'false,false,true');
}

// store 行为：默认 UI、合法值切换、坏值不污染
// 选中的分区是**浏览器偏好**（跟面板尺寸同类）：写 localStorage，下次进页面还在。
const TAB_STORAGE_KEY = 'dsh.setting-pro.tab';
settingsTabStore.set('agent');
equal('分区: 能切到 Agent', settingsTabStore.get(), 'agent');
equal('分区: 切换写进 localStorage（键名是对外契约）', storage.get(TAB_STORAGE_KEY), 'agent');
// 模拟重新进页面：init() 该从 localStorage 恢复
settingsTabStore.set('ui');
storage.set(TAB_STORAGE_KEY, 'host');
equal('分区: init() 恢复上次选中的分区', settingsTabStore.init(), 'host');
// 坏值 / 没存过 → 退回 UI，不猜一个不存在的分区
storage.set(TAB_STORAGE_KEY, '不存在的分区');
equal('分区: init() 遇到坏值退回 UI', settingsTabStore.init(), 'ui');
storage.delete(TAB_STORAGE_KEY);
equal('分区: init() 没存过时是 UI', settingsTabStore.init(), 'ui');
// set() 自己也挡坏值（不依赖 init）
settingsTabStore.set('乱来的值');
equal('分区: set() 挡坏值（不写进 localStorage）', settingsTabStore.get(), 'ui');
let tabNotified = 0;
const offTab = settingsTabStore.subscribe(() => {
	tabNotified += 1;
});
settingsTabStore.set('host');
settingsTabStore.set('host'); // 同值不该再通知
equal('分区: 变化才通知订阅者（同值不重复刷）', tabNotified, 1);
offTab();
settingsTabStore.set('ui');
equal('分区: 退订后不再通知', tabNotified, 1);

// —— 更新通道（`dsh.setting-pro.channel`）——
// 2026-12-05 用户报「更新通道改了保存不住」：机制上写盘是对的，问题在**读回来的显示** ——
// `channel` 不在 `<option>` 里时浏览器静默显示第一个选项（auto），看着就像没保存。
const { versionStore, CHANNEL_KEY: channelKey, CHANNEL_DEFAULT: channelDefault, channelOptions } = clientModule.probe;
equal('通道: 默认值是 auto（不含通道名的裸键也退回它）', channelDefault, 'auto');
// setChannel 当场写盘
versionStore.setChannel('alpha');
equal('通道: 选择写进 localStorage（键名是对外契约）', storage.get(channelKey), 'alpha');
equal('通道: 选择当场生效（不依赖重开设置页）', versionStore.getChannel(), 'alpha');
// 模拟重新进页面：initChannel 该从 localStorage 恢复
storage.set(channelKey, 'next');
equal('通道: initChannel() 恢复上次选的通道（这就是「保存住」的定义）', versionStore.initChannel(), 'next');
storage.delete(channelKey);
equal('通道: 没存过时 initChannel() 是 auto', versionStore.initChannel(), channelDefault);
storage.set(channelKey, '   ');
equal('通道: 存了空白时退回 auto（不显示成空下拉）', versionStore.initChannel(), channelDefault);
versionStore.setChannel('alpha');
versionStore.setChannel('');
equal('通道: setChannel 收到空串退回 auto', versionStore.getChannel(), channelDefault);
equal('通道: 空串退回也写进 localStorage（下次进页面才对得上）', storage.get(channelKey), channelDefault);
let channelWrites = 0;
const rawSetChannel = window.localStorage.setItem;
window.localStorage.setItem = (key, value) => {
	if (key === channelKey) channelWrites += 1;
	rawSetChannel(key, value);
};
versionStore.setChannel(channelDefault);
equal('通道: 同值不重复写盘', channelWrites, 0);
window.localStorage.setItem = rawSetChannel;
// 用户的选择必须**始终可见**：不在 Host 的通道表里也要补一条，不能静默落成 auto。
const channelList = { channels: ['latest', 'alpha'] };
deepEqual('通道选项: auto 在第一位 + 每个 dist-tag（顺序照 Host 报的）',
	channelOptions(channelList, 'alpha').values, ['auto', 'latest', 'alpha']);
check('通道选项: 在表里的通道不算 stale', channelOptions(channelList, 'alpha').stale === false);
check('通道选项: auto 永远不算 stale',
	channelOptions(channelList, channelDefault).stale === false);
deepEqual('通道选项: 记着但这次没查到的通道也进选项表（否则下拉会静默显示 auto）',
	channelOptions(channelList, 'beta').values, ['auto', 'latest', 'alpha', 'beta']);
check('通道选项: 补进来的那条标 stale（给文案加后缀）', channelOptions(channelList, 'beta').stale === true);
deepEqual('通道选项: 还没查回载荷时也保留用户的选择',
	channelOptions(null, 'beta').values, ['auto', 'beta']);
// 第一次进页面就断网时 `channels` 是空的：这时下拉里只剩 auto，用户记着的通道会被浏览器顶掉。
deepEqual('通道选项: registry 一次都没查成（channels 空）时也保留用户的选择',
	channelOptions({ channels: [] }, 'alpha').values, ['auto', 'alpha']);
check('通道选项: channels 空时那条标 stale（文案说「这次没查到」，不说它不存在）',
	channelOptions({ channels: [] }, 'alpha').stale === true);
deepEqual('通道选项: channels 里混进 auto 也不重复',
	channelOptions({ channels: ['auto', 'latest'] }, 'latest').values, ['auto', 'latest']);
// 渲染层验证：store 里记着 beta、载荷里没有 beta，下拉仍应把 beta 渲染成选中项。
// （这就是用户那个「改了没保存」的形态：不补这一条，浏览器会把下拉显示成 auto。）
versionStore.setChannel('beta');
const channelSelectOf = (node) => {
	const stack = [node];
	while (stack.length > 0) {
		const item = stack.pop();
		if (Array.isArray(item)) { stack.push(...item); continue; }
		if (item === null || typeof item !== 'object') continue;
		// 函数组件在渲染树里只是个元素：要像 renderNode 那样真的调一次才看得到它的产物。
		if (typeof item.type === 'function') { stack.push(item.type(item.props ?? {})); continue; }
		if (item.props !== undefined && item.props.className === 'dspro_select') return item;
		stack.push(...(item.children ?? []));
	}
	return null;
};
const optionsOf = (select) => (select === null ? [] : (select.children ?? []).flat().map((opt) => opt.props.value));
{
	const staleSelect = channelSelectOf(treeFor('host'));
	check('通道渲染: 下拉框存在', staleSelect !== null);
	equal('通道渲染: 下拉的 value 就是记着的通道（不是 auto）',
		staleSelect === null ? null : staleSelect.props.value, 'beta');
	deepEqual('通道渲染: 记着的通道不在载荷里时补进选项表',
		optionsOf(staleSelect), ['auto', 'latest', 'alpha', 'beta']);
	// 选中项存在 => 浏览器显示的就是 beta。以前缺这一条，value 落不到任何 option 上。
	check('通道渲染: beta 真的在选项里（下拉不会退回显示 auto）',
		optionsOf(staleSelect).includes(staleSelect === null ? '' : staleSelect.props.value));
	versionStore.setChannel(channelDefault);
}

// tab 条有样式（否则界面上是三个浏览器默认裸按钮）。CSS 是注入的字符串、
// 假 DOM 不看样式，所以只能像字号那样做源码断言。
check('分区: tab 条有 CSS 规则', clientSource.includes(".dspro_tabs{") && clientSource.includes(".dspro_tab{"));
check('分区: 选中态有 CSS（aria-selected 驱动，不靠 JS 改 class）',
	clientSource.includes('.dspro_tab[aria-selected="true"]'));
check('分区: tab 样式只用主题 token，不写死色值',
	!/\.dspro_tab[s]?\{[^}]*#[0-9a-f]{3,6}/iu.test(clientSource)
	&& !/\.dspro_tab[s]?\{[^}]*rgb\(/iu.test(clientSource));

// 两块共享同一份 /status：轮询只能起一次（否则每 2s 两份请求）
check('两 tab 共享一份 /status 轮询（OPS_POLL_MS 只出现在一处 setInterval）',
	(clientSource.match(/setInterval\([^)]*OPS_POLL_MS/gu) ?? []).length === 1);

// 组件初始 status 是 null，上面的渲染只走到「读取中」；把源码里**所有** t('key') 抽出来
// 逐个核对，才能覆盖状态行 / 错误行那些只在有状态时才渲染的文案键。
const usedKeys = [...new Set([...clientSource.matchAll(/\bt\('([a-zA-Z]+)'\)/gu)].map((match) => match[1]))];
check('字典: 源码用到的 t(key) 都在 zh/en 里',
	usedKeys.every((key) => Object.prototype.hasOwnProperty.call(dict.zh, key) && Object.prototype.hasOwnProperty.call(dict.en, key)),
	usedKeys.filter((key) => !(key in dict.zh) || !(key in dict.en)).join(', '));
check('字典: t(key) 数量合理（防抽键正则失效）', usedKeys.length >= 30, String(usedKeys.length));

// 用户报过「空闲后重启不可点」：排程按钮不得再被 supported / armed 关掉。
check('按钮: 排程按钮不再因 !supported 被禁用', !clientSource.includes('disabled: !supported'));
check('按钮: 只有动作进行中才禁用', /disabled: working,/u.test(clientSource));
check('按钮: 取消排程仍只在已排程时可用', /disabled: !armed \|\| working,/u.test(clientSource));
check('真回执防护: 非 JSON 响应不当成功（含 missing 标记）', clientSource.includes("includes('application/json')") && clientSource.includes('missing: true'));

// #endregion

// #region 8c. 工作区树快捷按钮：收起/展开 + 定位当前会话（假树 DOM，点行模拟 onToggle）

// 纯函数先测（决策逻辑不依赖 DOM）。
equal('树纯函数: 有展开行 → 收起语义', clientModule.probe.treeToggleAction(3), 'collapse');
equal('树纯函数: 全折起 → 展开语义', clientModule.probe.treeToggleAction(0), 'expand');
const markedRows = [
	{ key: 'workspace:', expanded: true, marked: false },
	{ key: 'workspace:a', expanded: false, marked: true },
	{ key: 'workspace:a1', expanded: true, marked: true }
];
equal('树纯函数: 折叠的标记祖先取最深那个', clientModule.probe.treeCollapsedMarkedAncestor(markedRows), 'workspace:a');
equal('树纯函数: 没有折叠标记祖先 → null', clientModule.probe.treeCollapsedMarkedAncestor([...markedRows.slice(0, 1), { key: 'workspace:a', expanded: true, marked: true }]), null);
equal('树纯函数: 已展开的标记行取最深那个', clientModule.probe.treeDeepestMarkedExpanded(markedRows), 'workspace:a1');
equal('树纯函数: 无标记行 → null', clientModule.probe.treeDeepestMarkedExpanded([{ key: 'workspace:', expanded: true, marked: false }]), null);
equal('树纯函数: 子分组点击取第一个折叠的', clientModule.probe.treeDescendantClick({ children: [{ key: 'x', expanded: true }, { key: 'y', expanded: false }] }), 'y');
equal('树纯函数: 子分组全展开 → null', clientModule.probe.treeDescendantClick({ children: [{ key: 'x', expanded: true }] }), null);
check('树常量: 类名前缀走 dspro_*（命名约定）',
	clientModule.probe.TREE_TOOLBAR_CLASS.startsWith('dspro_')
	&& clientModule.probe.TREE_BTN_CLASS.startsWith('dspro_')
	&& clientModule.probe.TREE_FLASH_CLASS.startsWith('dspro_'));

// 源码断言：DOM 注入那几条纪律。
check('树注入: 锚点是 _searchSlot（类名后缀，哈希会变本地名稳定）', clientSource.includes('[class*="_searchSlot"]'));
check('树注入: 行锚点用 data-row-key 前缀（不靠 className）', clientSource.includes("startsWith('workspace:')"));
check('树注入: 操作靠 row.click()（走官方 onToggle，含 dropWatermarks）', /\.row\.click\(\)/u.test(clientSource));
check('树注入: 不写死色值，flash/按钮只用主题 token',
	!/\.dspro_tree(Btn|Flash|Toolbar)\{[^}]*#[0-9a-f]{3,8}/iu.test(clientSource)
	&& clientSource.includes('var(--dsw-alias-state-business-primary)'));
check('树注入: 不用 innerHTML（约束 20）', !clientSource.includes('innerHTML'));
check('树注入: 逐轮等重渲染有上限（不无限点）', clientSource.includes('rounds > TREE_ROUNDS_MAX'));
check('树注入: 收起/展开二合一（同一按钮两种语义）',
	clientSource.includes("anyExpanded ? 'treeCollapseAll' : 'treeExpandAll'"));
check('树注入: data-hidden 有真生效的 CSS（只打标不生效等于没藏）',
	clientSource.includes("'.' + TREE_TOOLBAR_CLASS + '[data-hidden=\"true\"]{display:none}'"));
check('树注入: 按钮图标由 makeIcon 造（唯一入口，别各写各的）', clientSource.includes('makeIcon(iconD)'));
// ⚠️ 回归（2026-11-11 用户报「看不到收起/展开按钮」）：图标用 createElement 造出来的是
// **HTML 命名空间**元素，浏览器不渲染 path（实测 getBoundingClientRect 是 0×0），
// 于是按钮框在、点击也在，就是**一点图标都看不见**。所以造 svg/path 必须走 createElementNS。
check('树注入: 图标走 SVG 命名空间（createSvg / createElementNS，约束 30）',
	clientSource.includes('createElementNS(SVG_NS')
	&& /const svg = createSvg\('svg'\);/u.test(clientSource)
	&& /const path = createSvg\('path'\);/u.test(clientSource));
// 只在**代码行**上判：注释里写着 `document.createElement('svg')` 是在解释这个坑，
// 不该被自己的回归断言打成失败（源码断言要么剥注释、要么按行筛，别拿整段文本正则）。
const codeLines = clientSource
	.split('\n')
	.filter((line) => {
		const text = line.trim();
		return !text.startsWith('*') && !text.startsWith('//');
	});
check('树注入: 不再用 createElement 造 svg / path（那会落进 HTML 命名空间）',
	!codeLines.some((line) => /document\.createElement\('(svg|path)'\)/u.test(line)));
// 复用 region 8 已有的 `usedKeys`：新加的三个文案键必须在两本字典里都有。
for (const treeKey of ['treeCollapseAll', 'treeExpandAll', 'treeLocateCurrent']) {
	check('字典: 树按钮文案键同时进 zh/en — ' + treeKey,
		Object.prototype.hasOwnProperty.call(dict.zh, treeKey) && Object.prototype.hasOwnProperty.call(dict.en, treeKey));
}

// —— DOM 注入路：假树 + 手动 sync ——
// region 8 的 apply 已经跑过一遍：globalThis.document 当时是 fakeDocument（无工作区树），
// 树工具那次 sync 找不到锚点、静默不画。这里换一棵带树的假 DOM 重跑 apply。
const treeDocument = createFakeDom();
globalThis.document = treeDocument;
const treeDisposers = [];
const treeSlots = createFakeSlots();
const treeModule = clientDefinition.factory((spec) => (spec === 'react' ? fakeReact : (() => { throw new Error('unexpected require'); })()));
treeModule.apply({
	effect: (fn) => {
		const disposer = fn();
		if (typeof disposer === 'function') treeDisposers.push(disposer);
		return disposer;
	},
	locale: { register: () => () => {}, bind: () => (key) => dict.zh[key] ?? 'MISSING:' + key },
	slots: treeSlots
});
// region 8 那一轮的 30s 对齐定时器还在跑：先把它的 effect 收摊，避免它把节点插进旧树。
for (const disposer of clientDisposers) disposer();

{
	// 场景一：根分组展开 + 一个子分组展开 + 当前会话在另一个折叠的子分组里。
	// 展开态：root=true, a=true（a 里有当前会话的标记链）, b=false（当前会话在 b 里）。
	const expanded = new Map([['', true], ['a', true], ['b', false]]);
	const tree = treeDocument.__buildWorkspaceTree({
		expanded,
		marked: new Set(['', 'a', 'b']), // 照官方：祖先链 + 已展开且 containsCurrent
		tree: new Map([['', ['a', 'b']]]),
		sessions: new Map([['b', ['s1']]]),
		currentSession: 's1'
	});
	treeModule.probe.tree.sync();
	const toolbar = tree.header.querySelector('[class*="_treeToolbar"]');
	check('树注入: 按钮组挂在 sectionHeader 上', toolbar !== null);
	check('树注入: 挂在 searchSlot 的父节点（锚点没选错）', toolbar !== null && toolbar.parentElement === tree.header);
	check('树注入: 两个按钮（收起/展开二合一 + 定位）',
		toolbar !== null && toolbar.querySelectorAll('button').length === 2);
	check('树注入: 按钮带 aria-label（读屏可读）',
		toolbar !== null && toolbar.querySelectorAll('button')[0].getAttribute('aria-label') === dict.zh.treeCollapseAll);
	// ⚠️ 回归（2026-11-11 用户报「看不到收起/展开按钮」）：图标用 `createElement('svg')` 造出来
	// 落在 **HTML 命名空间**，浏览器不渲染它内部的 path（实测 getBoundingClientRect 是 0×0）——
	// 按钮框在、点击也在，界面上却是一片空白。这里拿**真实造出来的节点**核对命名空间。
	const iconSvgs = toolbar === null ? [] : toolbar.querySelectorAll('svg');
	check('树注入: 每个按钮都有图标（不会出现空白按钮）', iconSvgs.length === 2);
	check('树注入: 图标 svg 落在 SVG 命名空间（createElement 造的 HTML 元素不渲染）',
		iconSvgs.every((svg) => svg.namespaceURI === 'http://www.w3.org/2000/svg'));
	check('树注入: 图标 path 与 svg 同命名空间（两层都不能落进 HTML）',
		iconSvgs.every((svg) => {
			const path = svg.querySelector('path');
			return path !== null && path.namespaceURI === 'http://www.w3.org/2000/svg';
		}));

	// 场景二：收起全部 —— 有展开行 → 点所有 aria-expanded=true 的行。
	const before = treeDocument.querySelectorAll('[data-row-key^="workspace:"]').map((row) => row.getAttribute('aria-expanded'));
	toolbar.querySelectorAll('button')[0].click();
	equal('树操作: 收起全部把根分组与子分组都点了（模拟 onToggle 翻转）', tree.log.length, 2);
	check('树操作: 收起前确实存在展开行', before.includes('true'));

	// 场景三：全折起后按钮语义翻成「展开全部」。
	expanded.set('', false);
	expanded.set('a', false);
	treeDocument.querySelectorAll('[role="group"]').forEach((group) => group.remove());
	treeModule.probe.tree.sync();
	check('树操作: 全折起后按钮文案翻成展开全部',
		toolbar.querySelectorAll('button')[0].getAttribute('aria-label') === dict.zh.treeExpandAll);

	// 场景四：展开全部 —— 嵌套子分组只有父亲展开后才渲染，逐轮点。
	tree.log.length = 0;
	toolbar.querySelectorAll('button')[0].click();
	await new Promise((resolve) => setTimeout(resolve, 500)); // 逐轮 TREE_ROUND_MS=60ms，几轮够
	check('树操作: 展开全部逐轮点到叶子（点了不止一轮）', tree.log.length >= 3, JSON.stringify(tree.log));
	const allExpanded = treeDocument.querySelectorAll('[data-row-key^="workspace:"]').every((row) => row.getAttribute('aria-expanded') === 'true');
	check('树操作: 展开全部后所有分组行都是展开态', allExpanded);

	// 场景五：定位当前会话 —— 会话行可见时滚动 + 闪烁。
	const sessionRow = treeDocument.querySelector('[data-row-key^="session:"][aria-selected="true"]');
	check('树定位: 当前会话行在假树里', sessionRow !== null);
	if (sessionRow !== null) sessionRow.scrolled = [];
	toolbar.querySelectorAll('button')[1].click();
	// 这棵树没给 `scroll` 几何 → 走兜底：`scrollIntoView({block:'center'})`。
	// 断言的是 **center** 而不是「调过一次」：`nearest` 会把行贴到顶/底边（2026-11-12 报的 bug）。
	check('树定位: 没有几何信息时退回 scrollIntoView 且居中（block:center，不是 nearest）',
		sessionRow !== null
		&& sessionRow.scrolled.length === 1
		&& sessionRow.scrolled[0] !== null
		&& sessionRow.scrolled[0].block === 'center');
	check('树定位: 命中时挂 flash class（动画描边）',
		sessionRow !== null && String(sessionRow.className).includes(clientModule.probe.TREE_FLASH_CLASS));
	await new Promise((resolve) => setTimeout(resolve, 1400 + 300));
	check('树定位: flash class 到时撤掉', sessionRow !== null && !String(sessionRow.className).includes(clientModule.probe.TREE_FLASH_CLASS));
}

{
	// 场景六：当前会话被折叠遮住 —— 逐轮展开祖先链再定位。
	// 先把场景一的树根摘掉：sync() 靠 querySelector 找锚点，旧树不摘会命中旧 header。
	const oldRoot = treeDocument.body.children.find((child) => String(child.className) === 'Bh_root');
	if (oldRoot !== undefined) oldRoot.remove();
	const expanded = new Map([['', false]]);
	const tree = treeDocument.__buildWorkspaceTree({
		expanded,
		marked: new Set(['']),
		tree: new Map([['', ['a']]]),
		sessions: new Map([['a', ['s2']]]),
		currentSession: 's2'
	});
	treeModule.probe.tree.sync();
	const toolbar = tree.header.querySelector('[class*="_treeToolbar"]');
	toolbar.querySelectorAll('button')[1].click();
	await new Promise((resolve) => setTimeout(resolve, 400));
	check('树定位: 折叠祖先被逐轮点开', tree.log.some((entry) => entry.key === '' && entry.next === true));
}

{
	// 场景六c：折叠分组“直接包含当前会话”但没有 folderActive 标记 —— 这就是用户
	// 实测“点了没效果”的根因。官方规则：active = descendant || (expanded && containsCurrent)，
	// 所以“折叠 + 直接包含当前会话”时标记不渲染；旧逻辑看到没标记就静默停手。
	const oldRoot6c = treeDocument.body.children.find((child) => String(child.className) === 'Bh_root');
	if (oldRoot6c !== undefined) oldRoot6c.remove();
	const expanded6c = new Map([['', false]]);
	const tree6c = treeDocument.__buildWorkspaceTree({
		expanded: expanded6c,
		marked: new Set(), // 没有 folderActive 标记（官方折叠直含当前会话就是这样）
		sessions: new Map([['', ['s9']]]),
		currentSession: 's9'
	});
	treeModule.probe.tree.sync();
	const toolbar6c = tree6c.header.querySelector('[class*="_treeToolbar"]');
	toolbar6c.querySelectorAll('button')[1].click();
	await new Promise((resolve) => setTimeout(resolve, 400));
	check('树定位: 无 folderActive 标记时也会展开折叠分组',
		tree6c.log.some((entry) => entry.key === '' && entry.next === true));
	const hit6c = tree6c.root.querySelector('[data-row-key="session:s9"]');
	check('树定位: 无标记场景下最终命中当前会话行',
		hit6c !== null && hit6c.getAttribute('aria-selected') === 'true');
}

{
	// 场景六b：定位要把当前会话滚到树容器的**垂直正中**，不是「刚好露出来」。
	//
	// 回归背景（2026-11-12 用户报「定位当前会话，定位到树的中间位置，目前是最底部/最顶部」）：
	// 旧实现只 `scrollIntoView({block:'nearest'})` —— 行在视口外时它只把行**贴到最近的边**，
	// 于是从树顶看下去点定位，当前会话贴在顶端；从树底看，贴在底端。用户要的是居中。
	const oldRoot2 = treeDocument.body.children.find((child) => String(child.className) === 'Bh_root');
	if (oldRoot2 !== undefined) oldRoot2.remove();

	// 纯函数先测：目标 scrollTop = 当前 + 「行中心 → 容器中心的偏移」，并夹在 [0, max]。
	equal('居中滚动: 行在下方 → 滚到正中', treeModule.probe.treeCenterScrollTop(580, 24, 100, 300, 0, 1200), 342);
	equal('居中滚动: 内容不足一屏 → 无处可滚（0）', treeModule.probe.treeCenterScrollTop(580, 24, 100, 300, 0, 200), 0);
	equal('居中滚动: 超上限 → 夹到最大可滚值', treeModule.probe.treeCenterScrollTop(580, 24, 100, 300, 900, 1200), 900);
	equal('居中滚动: 算出负数 → 夹到 0（不把容器滚出去）', treeModule.probe.treeCenterScrollTop(140, 24, 100, 300, 40, 1200), 0);

	const sessions = new Map([['', Array.from({ length: 40 }, (_, index) => 'n' + (index + 1))]]);
	const scrollTree = treeDocument.__buildWorkspaceTree({
		expanded: new Map([['', true]]),
		marked: new Set(['']),
		sessions,
		currentSession: 'n20',
		// 容器：视口 300 高、内容 1200 高、行高 24、容器 top=100 → 行 n20 在内容第 480px 处。
		scroll: { boxTop: 100, boxHeight: 300, contentHeight: 1200, rowHeight: 24, initialScrollTop: 0 }
	});
	treeModule.probe.tree.sync();
	const scrollToolbar = scrollTree.header.querySelector('[class*="_treeToolbar"]');
	const currentRow = scrollTree.root.querySelector('[data-row-key^="session:"][aria-selected="true"]');
	check('树定位: 带滚动几何的树里有当前会话行', currentRow !== null);
	scrollTree.list.scrollTop = 0;
	currentRow.scrolled = [];
	scrollToolbar.querySelectorAll('button')[1].click();
	// 期望：list.scrollTop 被设成「让行中心落在容器中心」的值（342），并且**没**去滚外层。
	const rowRect = currentRow.getBoundingClientRect();
	const expectedTop = scrollTree.list.rect.top + 300 / 2 - 24 / 2;
	check('树定位: 当前会话被滚到树容器垂直正中', Math.abs(rowRect.top - expectedTop) <= 1,
		rowRect.top + ' vs ' + expectedTop);
	check('树定位: 居中靠改树容器 scrollTop（不是 scrollIntoView 连带滚外层）',
		currentRow.scrolled.length === 0 && Math.abs(scrollTree.list.scrollTop - 342) <= 1,
		String(scrollTree.list.scrollTop));
	check('树定位: 命中时仍挂 flash class',
		String(currentRow.className).includes(clientModule.probe.TREE_FLASH_CLASS));
	// 再点一次：已经居中，不该再滚走（幂等，不抖）。
	const settledTop = currentRow.getBoundingClientRect().top;
	scrollToolbar.querySelectorAll('button')[1].click();
	check('树定位: 已居中时重复点不偏移', Math.abs(currentRow.getBoundingClientRect().top - settledTop) <= 1);
}

// 场景七：无锚点（rail 模式 / 扁平分组 / 搜索结果态）→ 静默不画，不抛错。
{
	const flatDocument = createFakeDom();
	const flatModule = clientDefinition.factory((spec) => (spec === 'react' ? fakeReact : (() => { throw new Error('unexpected require'); })()));
	const flatDisposers = [];
	globalThis.document = flatDocument;
	flatModule.apply({
		effect: (fn) => {
			const disposer = fn();
			if (typeof disposer === 'function') flatDisposers.push(disposer);
			return disposer;
		},
		locale: { register: () => () => {}, bind: () => (key) => dict.zh[key] ?? 'MISSING:' + key },
		slots: createFakeSlots()
	});
	// 扁平分组：没有 workspace: 分组行。
	flatDocument.__buildWorkspaceTree({ flat: true });
	flatModule.probe.tree.sync();
	check('树注入: 扁平分组态静默不画（不抛错）', flatDocument.querySelector('[class*="_treeToolbar"]') === null);
	// 搜索展开：searchSlot 带Expanded后缀。
	const searchDocument = createFakeDom();
	globalThis.document = searchDocument;
	const searchTree = searchDocument.__buildWorkspaceTree({
		expanded: new Map([['', true]]),
		marked: new Set(['']),
		searching: true
	});
	flatModule.probe.tree.sync();
	const toolbar2 = searchTree.header.querySelector('[class*="_treeToolbar"]');
	check('树注入: 搜索展开时按钮组标记隐藏（不挡搜索框）',
		toolbar2 !== null && toolbar2.getAttribute('data-hidden') === 'true');
	for (const disposer of flatDisposers) disposer();
}

// 场景八：卸载 —— 按钮组撤掉、异步轮次作废。
globalThis.document = treeDocument;
treeModule.probe.tree.sync();
const toolbar3 = treeDocument.querySelector('[class*="_treeToolbar"]');
check('树注入: 换回树 DOM 后按钮组重新挂回（30s 轮询 / sync 句柄）', toolbar3 !== null);
for (const disposer of treeDisposers) disposer();
check('卸载: 树按钮组撤掉', treeDocument.querySelector('[class*="_treeToolbar"]') === null);
// apply 里那几份常驻定时器仍在跑：把 globalThis.document 恢复到 region 8 的假 DOM，
// 让收尾段（region 15 文档自洽）看到的 document 稳定。
globalThis.document = fakeDocument;

// #endregion

// #region 8b. 在跑会话的行文本描述（工具输出用）
equal('describeRunningSession: 工作区 · 标题（id）',
	describeRunningSession({ sessionId: 's1', workspace: 'dsh_setting_pro', title: '修登录 bug' }),
	'dsh_setting_pro · 修登录 bug（s1）');
equal('describeRunningSession: 只有工作区', describeRunningSession({ sessionId: 's1', workspace: 'game', title: '' }), 'game（s1）');
equal('describeRunningSession: 只有标题', describeRunningSession({ sessionId: 's1', workspace: '', title: '聊天' }), '聊天（s1）');
equal('describeRunningSession: 什么都没有就退回 id', describeRunningSession({ sessionId: 's1' }), 's1');
// 取会话 id 的判据（真实条目只有 `id`；`session.id` 是兜底；两者都没有必须给空串）
equal('agentIdOf: 用 agent.id（真实字段）', agentIdOf({ id: 'a1', session: { id: 'a1' } }), 'a1');
equal('agentIdOf: 没有 id 时退到 session.id', agentIdOf({ session: { id: 'a2' } }), 'a2');
equal('agentIdOf: 只有旧的 sessionId 字段 → 空串（不再拿它当 id）', agentIdOf({ sessionId: 'a3' }), '');
equal('agentIdOf: 什么都没有 → 空串（绝不能是字符串 undefined）', agentIdOf({}), '');
equal('agentIdOf: null 条目 → 空串', agentIdOf(null), '');
equal('agentIdOf: id 不是字符串 → 空串（不 String() 造出 "undefined"）', agentIdOf({ id: undefined }), '');
equal('describeRunningSession: 坏输入不抛', describeRunningSession(null), 'unknown');
// #endregion

// #region 9. 宿主判据：cgroup 叶子，而不是父进程 comm

const DSH_CGROUP = '0::/user.slice/user-1000.slice/user@1000.service/app.slice/dsh.service\n';

deepEqual(
	'describeHost: 真实 dsh.service（父进程是 npx 也算支持）',
	describeHost({ env: { INVOCATION_ID: 'x', JOURNAL_STREAM: 'y' }, cgroup: () => DSH_CGROUP }),
	{ supported: true, supervisor: 'systemd', unit: 'dsh.service', unitSource: 'cgroup', reason: '宿主是 systemd 用户服务 dsh.service' }
);
deepEqual(
	'describeHost: env 覆盖优先',
	describeHost({ env: { [UNIT_ENV]: 'dsh-staging.service' }, cgroup: () => DSH_CGROUP }),
	{ supported: true, supervisor: 'systemd', unit: 'dsh-staging.service', unitSource: 'env', reason: UNIT_ENV + ' 指定了单元，跳过探测' }
);
const scopeHost = describeHost({ env: { INVOCATION_ID: 'x' }, cgroup: () => '0::/user.slice/user-1000.slice/user@1000.service/app.slice/run-123.scope\n' });
equal('describeHost: 叶子是 scope → 不支持', scopeHost.supported, false);
check('describeHost: 叶子是 scope 时给出原因', scopeHost.reason.includes('不是 .service'));
const unreadableHost = describeHost({
	env: { INVOCATION_ID: 'x' },
	cgroup: () => {
		throw new Error('ENOENT');
	}
});
equal('describeHost: /proc 读不到 → 不支持', unreadableHost.supported, false);
const managerHost = describeHost({ env: { JOURNAL_STREAM: 'y' }, cgroup: () => '0::/user.slice/user-1000.slice/user@1000.service\n' });
equal('describeHost: 叶子是用户管理器 → 拒绝重启', managerHost.supported, false);
check('describeHost: 管理器拒绝有明确原因', managerHost.reason.includes('用户管理器'));
equal('describeHost: 有服务 cgroup 但缺 systemd 标记 → 不支持', describeHost({ env: {}, cgroup: () => DSH_CGROUP }).supported, false);

// ⚠️ 别写「本机此刻判为不支持」这类断言（约束 27 的同类纪律）：这台机器上跑探针时
// /proc/self/cgroup 反映的是**真实宿主**（dsh.service → supported=true），而作者的沙箱里
// 叶子是 dsh-subprocess-*.scope（supported=false）—— 同一条断言在两种环境里结论相反，
// 「探针绿不绿」就变成了「你在哪跑它」。这里只钉**与环境无关的形状**：
// supported 是布尔、与 reason 自洽、单元名形状正确。
check('runtime: supported 是布尔（不猜、不返回 undefined）', typeof fakeHostStatus.supported === 'boolean');
check('runtime: supported 与 reason 自洽（true 必带「宿主是…」的原因）',
	fakeHostStatus.supported === false
		|| String(fakeHostStatus.reason).startsWith('宿主是'));
// ⚠️ 兜底单元名是 `dsh`（**不是** `.service`），所以这里必须同时接受两种形状 ——
// 只写 `/^…\.service$/` 的话，「本进程不在 systemd 服务里」（沙箱里的常态）会让探针变红，
// 又回到约束 27 那条纪律：探针绿不绿不能取决于它在哪跑。
// 兜底名从 `resolveUnit` 现取（不写死字符串，改了兜底名这条断言跟着走）。
const FALLBACK_UNIT_NAME = resolveUnit({ cgroup: () => '0::/user.slice/x.scope\n' }).unit;
check('runtime: unit 形状正确（.service 或兜底名）',
	typeof fakeHostStatus.unit === 'string'
	&& (/^[A-Za-z0-9@._-]+\.service$/u.test(fakeHostStatus.unit)
		|| fakeHostStatus.unit === FALLBACK_UNIT_NAME));
check('runtime: unitSource 取已知三档之一', ['cgroup', 'env', 'fallback'].includes(fakeHostStatus.unitSource));
check('runtime: 不支持时带着原因', typeof fakeHostStatus.reason === 'string' && fakeHostStatus.reason !== '');
check('runtime: parentManaged 只是展示字段（布尔），不参与能不能重启的判据', typeof fakeHostStatus.parentManaged === 'boolean');

// #endregion

// #region 10. 最后启动时间

check('status: 带 startedAt（毫秒时间戳）', typeof fakeHostStatus.startedAt === 'number' && fakeHostStatus.startedAt > 0);
check('status: 带 uptimeMs（非负）', typeof fakeHostStatus.uptimeMs === 'number' && fakeHostStatus.uptimeMs >= 0);
check('status: startedAt + uptimeMs ≈ 现在', Math.abs((fakeHostStatus.startedAt + fakeHostStatus.uptimeMs) - Date.now()) < 5000);
equal('formatDuration: 秒', formatDuration(8_000), '8 秒');
equal('formatDuration: 分', formatDuration(125_000), '2 分 5 秒');
equal('formatDuration: 小时', formatDuration(3 * 3600_000 + 4 * 60_000), '3 小时 4 分');
equal('formatDuration: 天', formatDuration(2 * 86400_000 + 5 * 3600_000), '2 天 5 小时');
equal('formatDuration: 负数收敛到 0', formatDuration(-1), '0 秒');
// 组 7 那份 fake 已经收摊（工具被注销了），这里重新挂一份只用来验工具输出。
const startedCtx = fakeHostCtx({ running: [] });
apply(startedCtx.ctx);
const startedToolText = await startedCtx.tools.get('dsh_restart_status').execute();
for (const disposer of startedCtx.disposers) disposer();
check('工具输出: 含 startedAt 与 up', startedToolText.includes('startedAt:') && startedToolText.includes('(up '));

// #endregion

// #region 11. 版本与更新检查

equal('parseVersion: 基本三段', JSON.stringify(parseVersion('1.2.3')), JSON.stringify({ core: [1, 2, 3], pre: [] }));
equal('parseVersion: 预发布段', JSON.stringify(parseVersion('0.2.1-alpha.5')), JSON.stringify({ core: [0, 2, 1], pre: ['alpha', '5'] }));
equal('parseVersion: 忽略 build 元数据', JSON.stringify(parseVersion('1.0.0-rc.1+build.7')), JSON.stringify({ core: [1, 0, 0], pre: ['rc', '1'] }));
equal('parseVersion: 不认范围/标签', parseVersion('^1.2.3'), null);
equal('parseVersion: 不认两段', parseVersion('1.2'), null);

equal('compareVersions: 相等', compareVersions('1.2.3', '1.2.3'), 0);
check('compareVersions: patch 更高', compareVersions('1.2.4', '1.2.3') > 0);
check('compareVersions: minor 更高', compareVersions('1.3.0', '1.2.9') > 0);
check('compareVersions: 正式版高于预发布', compareVersions('0.2.0', '0.2.0-rc.2') > 0);
check('compareVersions: 0.2.1-alpha.5 > 0.2.0-rc.2（升级线跨越）', compareVersions('0.2.1-alpha.5', '0.2.0-rc.2') > 0);
check('compareVersions: alpha.10 > alpha.5（数字段按数值比）', compareVersions('1.0.0-alpha.10', '1.0.0-alpha.5') > 0);
check('compareVersions: alpha < beta（字母段按字典序）', compareVersions('1.0.0-alpha', '1.0.0-beta') < 0);
equal('compareVersions: 解析不出返回 null（不装作相等）', compareVersions('1.2.3', 'not-a-version'), null);

const DSH_MANIFEST = JSON.stringify({ name: DSH_PACKAGE, version: '0.2.0-rc.2' });
const fakeFs = (files) => ({
	exists: (file) => Object.prototype.hasOwnProperty.call(files, file),
	readFile: (file) => {
		if (!Object.prototype.hasOwnProperty.call(files, file)) throw new Error('ENOENT');
		return files[file];
	}
});
const binPath = '/opt/node_modules/@deepseek-ai/dsh/lib/bin.js';
deepEqual(
	'resolveDshVersion: 从 argv[1] 往上找到 dsh 包',
	resolveDshVersion({ env: {}, argv1: binPath, ...fakeFs({ '/opt/node_modules/@deepseek-ai/dsh/package.json': DSH_MANIFEST }) }),
	{ version: '0.2.0-rc.2', source: 'package', path: '/opt/node_modules/@deepseek-ai/dsh/package.json', name: DSH_PACKAGE }
);
const nearestResult = resolveDshVersion({
	env: {},
	argv1: '/opt/node_modules/@deepseek-ai/dsh/lib/bin.js',
	...fakeFs({ '/opt/node_modules/@deepseek-ai/dsh/lib/package.json': JSON.stringify({ name: 'dsh-lib', version: '9.9.9' }) })
});
equal('resolveDshVersion: 找不到 dsh 时记最近一个 manifest（标 nearest）', nearestResult.source, 'nearest');
// 回归（2026-10-18 本机实测）：nearest 那个 manifest 是**别的项目**的，绝不能拿它的版本号冒充 dsh。
// 当时全局 bin 是符号链接，往上走到 ~/.nvs/package.json → 报 dsh 1.7.1（真实 0.2.0-rc.2），
// 和 registry 一比永远「已是最新」，更新检查整个被废掉。
equal('resolveDshVersion: nearest 不冒充版本（version 必须 null）', nearestResult.version, null);
check('resolveDshVersion: nearest 仍留下线索（name / path）',
	nearestResult.name === 'dsh-lib' && typeof nearestResult.path === 'string');
check('resolveDshVersion: nearest → 更新检查判为「无法比较」（不是「已是最新」）', (() => {
	const summary = summariseVersions(nearestResult.version, { latest: '0.2.0-rc.2', alpha: '0.2.1-alpha.5' });
	return summary.comparable === false && summary.upToDate !== true && summary.newer === null;
})());

// 全局安装的 dsh 从 <prefix>/bin/dsh（符号链接）启动：不 realpath 就碰不到那个包。
const linkResult = resolveDshVersion({
	env: {},
	argv1: '/opt/prefix/bin/dsh',
	// 链接指向包里的入口，但 <prefix>/bin 往上走只有版本管理器自己的 manifest
	realpath: () => '/opt/prefix/lib/node_modules/@deepseek-ai/dsh/lib/bin.js',
	...fakeFs({
		'/opt/prefix/lib/node_modules/@deepseek-ai/dsh/package.json': DSH_MANIFEST,
		'/opt/prefix/package.json': JSON.stringify({ name: 'nvs', version: '1.7.1' })
	})
});
check('resolveDshVersion: bin 符号链接先 realpath 才认得 dsh 包', linkResult.source === 'package' && linkResult.version === '0.2.0-rc.2',
	JSON.stringify(linkResult));
const noRealpath = resolveDshVersion({
	env: {},
	argv1: '/opt/prefix/bin/dsh',
	realpath: (target) => target,
	...fakeFs({ '/opt/prefix/package.json': JSON.stringify({ name: 'nvs', version: '1.7.1' }) })
});
check('resolveDshVersion: 不 realpath（旧行为）也不再报别人的版本号', noRealpath.version === null && noRealpath.source === 'nearest',
	JSON.stringify(noRealpath));
check('resolveDshVersion: realpath 抛错时退回原路径（不至于整个判不出来）', (() => {
	const boom = resolveDshVersion({
		env: {},
		argv1: binPath,
		realpath: () => {
			throw new Error('EACCES');
		},
		...fakeFs({ '/opt/node_modules/@deepseek-ai/dsh/package.json': DSH_MANIFEST })
	});
	return boom.version === '0.2.0-rc.2' && boom.source === 'package';
})());
equal('resolveDshVersion: env 覆盖优先', resolveDshVersion({ env: { [DSH_VERSION_ENV]: '1.2.3' }, argv1: binPath }).source, 'env');
equal('resolveDshVersion: 什么都没有 → null', resolveDshVersion({ env: {}, argv1: '', ...fakeFs({}) }).version, null);

const REAL_TAGS = { next: '0.2.0-rc.2', latest: '0.2.0-rc.2', alpha: '0.2.1-alpha.5' };
const summary = summariseVersions('0.2.0-rc.2', REAL_TAGS);
equal('summariseVersions: 取到最高版本', summary.newest, '0.2.1-alpha.5');
equal('summariseVersions: 并指出它挂在哪个 tag', summary.newestTag, 'alpha');
check('summariseVersions: 只盯 latest 会漏（这里判出有更新）', summary.newer !== null && summary.newer.version === '0.2.1-alpha.5');
// 更新等级（x=主版本 / y=次版本 / z=修订）：界面据此换箭头样式，0.2.0-rc.2 → 0.2.1-alpha.5 只动修订号。
equal('summariseVersions: newer 带等级（只动修订号 → z）', summary.newer.level, 'z');
equal('versionUpdateLevel: x=主版本变化', versionUpdateLevel('0.2.0', '1.0.0'), 'x');
equal('versionUpdateLevel: y=次版本变化', versionUpdateLevel('0.2.0', '0.3.0'), 'y');
equal('versionUpdateLevel: z=修订变化', versionUpdateLevel('0.2.0', '0.2.1'), 'z');
equal('versionUpdateLevel: 预发布段不算更高档（0.2.0-rc.2 → 0.2.0 仍是 z）', versionUpdateLevel('0.2.0-rc.2', '0.2.0'), 'z');
equal('versionUpdateLevel: 缺基准/坏数据返回 null', versionUpdateLevel('garbage', '1.0.0'), null);
equal('summariseVersions: 次版本更新标 y', summariseVersions('0.2.0', { latest: '0.3.0' }).newer.level, 'y');
equal('summariseVersions: 主版本更新标 x', summariseVersions('0.2.0', { latest: '1.0.0' }).newer.level, 'x');
equal('summariseVersions: 当前同线 tag（rc）不存在时 line 为 null', summary.line, null);
const sameLine = summariseVersions('0.2.0-rc.2', { latest: '0.2.0-rc.2', rc: '0.2.0-rc.3' });
equal('summariseVersions: 同线 tag 有值就给出 line', JSON.stringify(sameLine.line), JSON.stringify({ tag: 'rc', version: '0.2.0-rc.3' }));
const upToDate = summariseVersions('0.2.0-rc.2', { latest: '0.2.0-rc.2' });
equal('summariseVersions: 已是最新时 newer=null', upToDate.newer, null);
equal('summariseVersions: 已是最新时 upToDate=true', upToDate.upToDate, true);
check('summariseVersions: 当前版本坏数据时不硬下结论', summariseVersions('garbage', REAL_TAGS).comparable === false);

let fetchCount = 0;
let versionClock = 1_000_000;
const fakeFetch = async () => {
	fetchCount += 1;
	return { ok: true, status: 200, json: async () => REAL_TAGS };
};
const checker = createVersionChecker({
	fetchImpl: fakeFetch,
	now: () => versionClock,
	ttlMs: VERSION_TTL_MS,
	env: { [DSH_VERSION_ENV]: '0.2.0-rc.2' },
	resolveCurrent: () => ({ version: '0.2.0-rc.2', source: 'env', path: null, name: DSH_PACKAGE })
});
const first = await checker.get();
equal('checker: 首次查询打了一次 registry', fetchCount, 1);
equal('checker: 报出 current', first.current, '0.2.0-rc.2');
check('checker: 报出有更新（alpha 通道）', first.newer !== null && first.newer.tag === 'alpha' && first.newer.level === 'z');
await checker.get();
equal('checker: TTL 内不再打 registry（缓存生效）', fetchCount, 1);
versionClock += VERSION_TTL_MS + 1;
await checker.get();
equal('checker: 过期后重新查询', fetchCount, 2);
await checker.get({ refresh: true });
equal('checker: refresh=1 强制重查', fetchCount, 3);

const failing = createVersionChecker({
	fetchImpl: async () => {
		throw new Error('network down');
	},
	now: () => versionClock,
	env: {},
	resolveCurrent: () => ({ version: '0.2.0-rc.2', source: 'env', path: null, name: DSH_PACKAGE })
});
const failedOnce = await failing.get();
check('checker: 查询失败记录 error', typeof failedOnce.error === 'string' && failedOnce.error.includes('network down'));
equal('checker: 失败时不给假的 tags', failedOnce.tags.length, 0);
const flaky = createVersionChecker({
	fetchImpl: (() => {
		let call = 0;
		return async () => {
			call += 1;
			if (call === 1) return { ok: true, status: 200, json: async () => REAL_TAGS };
			throw new Error('flaky');
		};
	})(),
	now: () => versionClock,
	env: {},
	resolveCurrent: () => ({ version: '0.2.0-rc.2', source: 'env', path: null, name: DSH_PACKAGE })
});
await flaky.get();
const keptGood = await flaky.get({ refresh: true });
check('checker: 一次网络抖动不抹掉上次成功结论', keptGood.tags.length === 3 && keptGood.newer !== null);
check('checker: 但会把 error 记上', typeof keptGood.error === 'string' && keptGood.error.includes('flaky'));

// #region 12. 机器名字（清洗 / 路径 / 存取）

equal('sanitizeMachineName: 去首尾空白', sanitizeMachineName('  小钢炮  '), '小钢炮');
equal('sanitizeMachineName: 折叠内部空白', sanitizeMachineName('a   b\tc'), 'a b c');
equal('sanitizeMachineName: 换行与控制字符换成空格', sanitizeMachineName('a\nb\u0000c'), 'a b c');
equal('sanitizeMachineName: 空串＝清除', sanitizeMachineName('   '), '');
equal('sanitizeMachineName: 非字符串 → null（调用方回 400）', sanitizeMachineName(42), null);
equal('sanitizeMachineName: 超长截断到上限', sanitizeMachineName('x'.repeat(MACHINE_NAME_MAX + 20)).length, MACHINE_NAME_MAX);
check('sanitizeMachineName: 上限是 64', MACHINE_NAME_MAX === 64);

equal('stateFilePath: 跟随 DSH_HOME', stateFilePath({ env: { DSH_HOME: '/tmp/dshhome' } }), '/tmp/dshhome/' + STATE_FILE);
equal('stateFilePath: DSH_HOME 为空时退到 ~/.dsh', stateFilePath({ env: {}, home: '/home/someone' }), '/home/someone/.dsh/' + STATE_FILE);

/** 假 fs：一个内存文件表，够 store 用（exists/read/write/rename/mkdir）。 */
function memoryFs(initial = {}) {
	const files = new Map(Object.entries(initial));
	return {
		files,
		existsSync: (file) => files.has(file),
		readFileSync: (file) => {
			if (!files.has(file)) throw Object.assign(new Error('ENOENT: ' + file), { code: 'ENOENT' });
			return files.get(file);
		},
		writeFileSync: (file, data) => {
			files.set(file, String(data));
		},
		renameSync: (from, to) => {
			if (!files.has(from)) throw Object.assign(new Error('ENOENT: ' + from), { code: 'ENOENT' });
			files.set(to, files.get(from));
			files.delete(from);
		},
		mkdirSync: () => {}
	};
}

const emptyFs = memoryFs();
const freshStore = createMachineStore({ env: {}, file: '/state/' + STATE_FILE, fs: emptyFs });
equal('store: 文件不存在时名字为空', freshStore.read().name, '');
equal('store: 文件不存在不算错误', freshStore.read().error, null);
const written = freshStore.write('  工作机  ');
check('store: 写入成功', written.ok === true && written.name === '工作机');
equal('store: 写入后能读回（清洗过）', freshStore.read().name, '工作机');
check('store: 写入走临时文件 + rename（落盘的是正式文件）', emptyFs.files.has('/state/' + STATE_FILE)
	&& !emptyFs.files.has('/state/' + STATE_FILE + '.tmp'));
equal('store: 落盘 JSON 里是 machineName 键', JSON.parse(emptyFs.files.get('/state/' + STATE_FILE)).machineName, '工作机');
check('store: name() 走进程内缓存', freshStore.name() === '工作机');
const cleared = freshStore.write('');
check('store: 空串清除', cleared.ok === true && cleared.name === '');
equal('store: 清除后读回为空', freshStore.read().name, '');

const badJsonFs = memoryFs({ ['/state/' + STATE_FILE]: '{not json' });
const badJsonStore = createMachineStore({ env: {}, file: '/state/' + STATE_FILE, fs: badJsonFs });
equal('store: 坏 JSON 退回空名字', badJsonStore.read().name, '');
check('store: 坏 JSON 记 error（不抛）', typeof badJsonStore.read().error === 'string');

const wrongTypeFs = memoryFs({ ['/state/' + STATE_FILE]: JSON.stringify({ machineName: 123 }) });
const wrongTypeStore = createMachineStore({ env: {}, file: '/state/' + STATE_FILE, fs: wrongTypeFs });
equal('store: machineName 非字符串时按空名字处理', wrongTypeStore.read().name, '');
check('store: 并说明原因', String(wrongTypeStore.read().error).includes('不是字符串'));

const keepFs = memoryFs({ ['/state/' + STATE_FILE]: JSON.stringify({ machineName: '旧名', other: 'keep-me' }) });
const keepStore = createMachineStore({ env: {}, file: '/state/' + STATE_FILE, fs: keepFs });
keepStore.write('新名');
const kept = JSON.parse(keepFs.files.get('/state/' + STATE_FILE));
check('store: 写名字不丢同文件里的其它键', kept.other === 'keep-me' && kept.machineName === '新名');

const brokenFs = memoryFs();
brokenFs.writeFileSync = () => {
	throw Object.assign(new Error('EROFS: read-only file system'), { code: 'EROFS' });
};
const brokenStore = createMachineStore({ env: {}, file: '/state/' + STATE_FILE, fs: brokenFs });
const brokenResult = brokenStore.write('x');
check('store: 写失败返回 write-failed 而不是抛', brokenResult.ok === false && brokenResult.code === 'write-failed');
check('store: 写失败带原因', String(brokenResult.message).includes('EROFS'));

equal('store: 非字符串写入被拒', createMachineStore({ env: {}, file: '/s', fs: memoryFs() }).write(undefined).code, 'bad-request');

// —— 一个文件两个键：写名字不能抹掉开关，反之亦然（共用同一套 read-modify-write）——
const twoKeyFs = memoryFs();
const twoKeyStore = createMachineStore({ env: {}, file: '/state/' + STATE_FILE, fs: twoKeyFs });
twoKeyStore.write('客厅机');
twoKeyStore.writeAgentTools(false);
twoKeyStore.write('书房机');
equal('store: 改名字后开关仍是关', twoKeyStore.read().agentTools, false);
equal('store: 改名字后名字是新值', twoKeyStore.read().name, '书房机');
twoKeyStore.writeAgentTools(true);
equal('store: 改开关后名字没被抹掉', twoKeyStore.read().name, '书房机');
check('store: 落盘 JSON 里两个键都在', (() => {
	const row = JSON.parse(twoKeyFs.files.get('/state/' + STATE_FILE));
	return row.machineName === '书房机' && row.agentTools === true;
})());
// 开关只认布尔：文件里写了别的类型 → 按缺省（开）并记 error，不猜「1」=开
const badFlagFs = memoryFs({ ['/state/' + STATE_FILE]: JSON.stringify({ machineName: 'x', agentTools: 'false' }) });
const badFlagStore = createMachineStore({ env: {}, file: '/state/' + STATE_FILE, fs: badFlagFs });
equal('store: agentTools 非布尔时按缺省（开）', badFlagStore.read().agentTools, true);
check('store: agentTools 类型不对要说明原因', String(badFlagStore.read().error).includes('不是布尔值'));
equal('store: writeAgentTools 非布尔 → bad-request', createMachineStore({ env: {}, file: '/s', fs: memoryFs() }).writeAgentTools('nope').code, 'bad-request');
equal('store: 文件里没有 agentTools 键时用缺省（开）', createMachineStore({ env: {}, file: '/s', fs: memoryFs({ '/s': '{}' }) }).read().agentTools, AGENT_TOOLS_DEFAULT);
check('缺省值是开（不改既有行为：0.3.0 起工具一直注册着）', AGENT_TOOLS_DEFAULT === true);

// #endregion

// 环境隔离本身也要被钉住：一旦有人删了上面那几行，这里就红。
check('探针: DSH_HOME 指向仓库临时目录（不读真实 ~/.dsh）', stateFilePath().startsWith(probeHome), stateFilePath());

// #region 13. 重启工具是否开放给 agent（网关注册 / 即时注销 / 路由契约）

deepEqual('describeAgentTools: 一致（开 + 已注册）', describeAgentTools({ agentTools: true, agentToolsExposed: true, agentToolsNames: ['a', 'b', 'c'] }), 'on（3 个已注册）');
equal('describeAgentTools: 一致（关 + 未注册）', describeAgentTools({ agentTools: false, agentToolsExposed: false }), 'off（模型看不到这些工具）');
check('describeAgentTools: 网关没挂上时报未知（不猜）', describeAgentTools({ agentTools: true, agentToolsExposed: null }).includes('未知'));
check('describeAgentTools: 开了却没注册上 → 明确说不一致', (() => {
	const line = describeAgentTools({ agentTools: true, agentToolsExposed: false, agentToolsError: 'dup name' });
	return line.includes('不一致') && line.includes('dup name');
})());
check('describeAgentTools: 关着却还挂着 → 也说不一致', describeAgentTools({ agentTools: false, agentToolsExposed: true, agentToolsNames: ['x'] }).includes('不一致'));

// —— 完整闭环：假 fs + 假 ctx，开关关掉后工具真的从表里消失，打开又回来 ——
{
	const gateFs = memoryFs({ ['/state/' + STATE_FILE]: JSON.stringify({ machineName: '网关机' }) });
	const gateStore = createMachineStore({ env: {}, file: '/state/' + STATE_FILE, fs: gateFs });
	const gateCtx = fakeHostCtx({ running: [] });
	const gateControl = createRestartControl(gateCtx.ctx, { machine: gateStore });
	const gate = createToolGate(gateCtx.ctx, gateControl);
	gateControl.attachToolGate(gate);
	equal('网关: 缺省开放 → sync 后已注册', gate.sync(), true);
	equal('网关: 三个工具都在表里', gateCtx.tools.size, 3);
	check('网关: view.exposed 反映真实注册状态', gate.view.exposed === true);
	equal('网关: 状态快照也报已注册', gateControl.status().agentToolsExposed, true);

	// 关掉：即时注销，不重启
	const off = gateControl.setAgentTools(false);
	check('网关: 关掉返回 ok', off.ok === true && off.enabled === false);
	equal('网关: 关掉后工具表是空的', gateCtx.tools.size, 0);
	equal('网关: 状态快照报未注册', gateControl.status().agentToolsExposed, false);
	check('网关: 关掉时落盘写了 agentTools:false', JSON.parse(gateFs.files.get('/state/' + STATE_FILE)).agentTools === false);
	check('网关: 关掉时机器名字没被抹掉', JSON.parse(gateFs.files.get('/state/' + STATE_FILE)).machineName === '网关机');

	// 再打开：同名可以重新注册（NamedEntries 是按名增删）
	gateControl.setAgentTools(true);
	equal('网关: 再打开又注册回三个', gateCtx.tools.size, 3);
	equal('网关: 重复 sync 不重复注册', (gate.sync(), gateCtx.tools.size), 3);
	gate.dispose();
	equal('网关: dispose 注销干净', gateCtx.tools.size, 0);
	for (const disposer of gateCtx.disposers) disposer();
}

// —— 路由契约：GET 读 / POST 写 / 非布尔 400 / 非 GET-POST 405 ——
{
	const apiFs = memoryFs();
	const apiStore = createMachineStore({ env: {}, file: '/state/' + STATE_FILE, fs: apiFs });
	const apiCtx = fakeHostCtx({ running: [] });
	const apiControl = createRestartControl(apiCtx.ctx, { machine: apiStore });
	const apiGate = createToolGate(apiCtx.ctx, apiControl);
	apiControl.attachToolGate(apiGate);
	apiGate.sync();
	registerRoutes(apiCtx.ctx, apiControl, { get: async () => ({ current: '0' }) });
	const got = await callRoute(apiCtx.routes, ROUTE_AGENT_TOOLS);
	equal('route agent-tools: GET 200', got.statusCode, 200);
	const gotPayload = JSON.parse(got.body);
	check('route agent-tools: GET 带 enabled/exposed/names', gotPayload.enabled === true && gotPayload.exposed === true
		&& Array.isArray(gotPayload.names) && gotPayload.names.length === 3);
	const turned = await callRoute(apiCtx.routes, ROUTE_AGENT_TOOLS, {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: '{"enabled":false}'
	});
	equal('route agent-tools: POST false → 200', turned.statusCode, 200);
	check('route agent-tools: POST 之后确实注销了', apiCtx.tools.size === 0 && JSON.parse(turned.body).exposed === false);
	const turnedBack = await callRoute(apiCtx.routes, ROUTE_AGENT_TOOLS, {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: '{"enabled":true}'
	});
	equal('route agent-tools: POST true 又挂回来', JSON.parse(turnedBack.body).exposed, true);
	const badFlag = await callRoute(apiCtx.routes, ROUTE_AGENT_TOOLS, {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: '{"enabled":"false"}'
	});
	equal('route agent-tools: 非布尔 → 400（不猜字符串）', badFlag.statusCode, 400);
	equal('route agent-tools: 缺字段 → 400', JSON.parse(badFlag.body).code, 'bad-request');
	equal('route agent-tools: 非 GET/POST → 405', (await callRoute(apiCtx.routes, ROUTE_AGENT_TOOLS, { method: 'PUT' })).statusCode, 405);
	const statusAfter = JSON.parse((await callRoute(apiCtx.routes, ROUTE_STATUS)).body);
	check('route status: 带 agentTools 四个字段', statusAfter.agentTools === true && statusAfter.agentToolsExposed === true
		&& Array.isArray(statusAfter.agentToolsNames) && statusAfter.agentToolsError === null);

// README 的协议表里抄了一份 status 字段清单 —— 那是最容易漂的文档，用断言钉住：
// 表里列出的字段必须与 status() 真实产出的字段**完全一致**（不多不少）。
{
	const readme = readFileSync(new URL('./README.md', import.meta.url), 'utf8');
	const row = readme.split('\n').find((line) => line.startsWith('| `/setting-pro/status` |'));
	check('README: 协议表里有 /status 那一行', typeof row === 'string');
	const declared = row !== undefined
		? topLevelFields(row)
		: [];
	const actual = Object.keys(snapshot);
	const missing = actual.filter((name) => !declared.includes(name.replace(/\[\]$/u, '')));
	const extra = declared.filter((name) => !actual.includes(name.replace(/\[\]$/u, '')));
	check('README: status 字段清单与代码一致（不缺字段）', missing.length === 0, missing.join(', '));
	check('README: status 字段清单与代码一致（不多写已删字段）', extra.length === 0, extra.join(', '));
	check('README: status 清单条数合理（防解析失效）', declared.length >= 20, String(declared.length));
}
	// 状态里的 agentTools（开关值）与 agentToolsExposed（实际注册）必须分开报：
	// 「开了但没挂上」是真实可能（撞工具名），抹平成一致就是假回执。
	const skewed = JSON.parse((await callRoute(apiCtx.routes, ROUTE_STATUS)).body);
	check('route status: 两个字段都存在且类型正确', typeof skewed.agentTools === 'boolean' && typeof skewed.agentToolsExposed === 'boolean');
	check('route status: agentToolsError 正常时是 null', skewed.agentToolsError === null);
	check('route status: agentToolsNames 就是三个工具名', Array.isArray(skewed.agentToolsNames) && skewed.agentToolsNames.length === 3);

	for (const disposer of apiCtx.disposers) disposer();
}

// apply 这一层：开关是关的 → 一个工具都不注册（不是「注册完再撤」）。
// 用仓库里的临时 .probe-tmp 当 DSH_HOME（apply 内部会读它），用完删；不碰 ~/.dsh 的真文件。
{
	const tmpDir = fileURLToPath(new URL('./.probe-tmp/', import.meta.url));
	mkdirSync(tmpDir, { recursive: true });
	const savedHome = process.env.DSH_HOME;
	process.env.DSH_HOME = tmpDir;

	writeFileSync(tmpDir + '/' + STATE_FILE, JSON.stringify({ agentTools: false }), 'utf8');
	const offCtx = fakeHostCtx({ running: [] });
	apply(offCtx.ctx);
	equal('apply: 开关是关的 → 一个工具都不注册', offCtx.tools.size, 0);
	for (const disposer of offCtx.disposers) disposer();

	writeFileSync(tmpDir + '/' + STATE_FILE, JSON.stringify({ machineName: '默认' }), 'utf8');
	const onCtx = fakeHostCtx({ running: [] });
	apply(onCtx.ctx);
	equal('apply: 文件里没这个键 → 按缺省注册三个（不改既有行为）', onCtx.tools.size, 3);
	for (const disposer of onCtx.disposers) disposer();

	rmSync(tmpDir, { recursive: true, force: true });
	if (savedHome === undefined) delete process.env.DSH_HOME;
	else process.env.DSH_HOME = savedHome;
	equal('清理: 临时 DSH_HOME 已删掉', existsSync(tmpDir), false);
}

// 「开了但注册不上」的端到端：让假 tools 抛（撞名），apply 不能崩，状态要如实报不一致。
{
	const tmpDir = fileURLToPath(new URL('./.probe-tmp/', import.meta.url));
	mkdirSync(tmpDir, { recursive: true });
	const savedHome = process.env.DSH_HOME;
	process.env.DSH_HOME = tmpDir;
	writeFileSync(tmpDir + '/' + STATE_FILE, JSON.stringify({ agentTools: true }), 'utf8');
	const crashCtx = fakeHostCtx({ running: [] });
	crashCtx.ctx.tools = {
		register: () => {
			throw new Error('tool "dsh_restart_status" is already registered');
		}
	};
	let survived = true;
	try {
		apply(crashCtx.ctx);
	} catch (error) {
		survived = false;
	}
	check('apply: 工具注册抛错不把插件带崩（别的插件还能装）', survived === true);
	equal('apply: 崩的那次一个工具都没挂上', crashCtx.tools.size, 0);
	const crashed = JSON.parse((await callRoute(crashCtx.routes, ROUTE_STATUS)).body);
	check('apply: 开关开着但没挂上 → 状态如实报不一致', crashed.agentTools === true && crashed.agentToolsExposed === false);
	check('apply: 不一致时带出真实原因', String(crashed.agentToolsError).includes('already registered'));
	for (const disposer of crashCtx.disposers) disposer();
	rmSync(tmpDir, { recursive: true, force: true });
	if (savedHome === undefined) delete process.env.DSH_HOME;
	else process.env.DSH_HOME = savedHome;
}

check('index.js: 工具名单只有一处（网关 view.names 直接引用 TOOL_NAMES）', /names: TOOL_NAMES/.test(host));


// #endregion

// #region 14. 「性能与用量」那一行：供应商 · 模型 · 思考档位

const { describeModelState, selectionOfProjection, modelPillStore, MODEL_RETRY_STEPS, agentToolsSummary, agentToolsClass } = clientModule.probe;

/** 探针用的名字回调（与组件里那份同形，zh 直接取字典）。 */
const pillNames = (locale = 'zh') => {
	const table = dict[locale];
	return {
		provider: (id, catalogName) => (id === 'deepseek-account' ? table.pillProviderAccount : catalogName),
		effortDefault: () => table.pillEffortDefault,
		providerLine: () => table.pillProvider,
		modelLine: () => table.pillModel,
		effortLine: () => table.pillEffort,
		valueSep: () => table.pillValueSep,
		sourceRaw: () => table.pillSourceRaw,
		noEffort: () => table.pillNoEffort
	};
};

/** 官方目录快照的形状（`{current, groups, retainedEffort}`）。 */
const catalogState = (overrides = {}) => ({
	current: { provider: 'bailian', model: 'qwen3-max', reasoningEffort: 'high' },
	groups: [{
		id: 'bailian',
		name: '阿里云百炼',
		models: [{
			id: 'qwen3-max',
			name: 'Qwen3 Max',
			reasoning: { efforts: [{ id: 'high', name: '高' }, { id: 'low', name: '低' }], defaultEffort: 'low' }
		}]
	}],
	...overrides
});

const full = describeModelState(catalogState(), null, pillNames());
deepEqual('模型格: 三段 = 供应商 · 模型 · 档位', full.segments.map((segment) => segment.text), ['阿里云百炼', 'Qwen3 Max', '高']);
deepEqual('模型格: 悬停三行带内部 id', full.hover.split('\n'), [
	'供应商：阿里云百炼（bailian）',
	'模型：Qwen3 Max（qwen3-max）',
	'思考档位：高（high）'
]);
equal('模型格: 目录命中时不标「内部 id」', full.usingIds, false);

const account = describeModelState(catalogState({
	current: { provider: 'deepseek-account', model: 'd1', reasoningEffort: 'high' }
}), null, pillNames());
equal('模型格: deepseek-account 用本地化供应商名', account.segments[0].text, 'DeepSeek 账号');

// 档位没选：落到目录里的 defaultEffort（官方 trigger 同一条判据）
const defaulted = describeModelState({
	...catalogState(), current: { provider: 'bailian', model: 'qwen3-max' }
}, null, pillNames());
equal('模型格: 未显式选档位时显示目录默认档', defaulted.segments[2].text, '低');

// 档位 id 在目录里查不到：如实显示 id，不编一个中文名
const unknownEffort = describeModelState({
	...catalogState(), current: { provider: 'bailian', model: 'qwen3-max', reasoningEffort: 'ultra' }
}, null, pillNames());
equal('模型格: 目录里没有的档位 id 原样显示', unknownEffort.segments[2].text, 'ultra');

// 模型没有 reasoning：档位取目录的 retainedEffort，并说明「没有可选档位」
const noReasoning = describeModelState({
	current: { provider: 'p', model: 'm' },
	groups: [{ id: 'p', name: 'P', models: [{ id: 'm', name: 'M' }] }],
	retainedEffort: 'remembered'
}, null, pillNames());
deepEqual('模型格: 无 reasoning 时用 retainedEffort', noReasoning.segments.map((segment) => segment.text), ['P', 'M', 'remembered']);
check('模型格: 无 reasoning 时悬停说明「没有可选档位」', noReasoning.hover.includes(dict.zh.pillNoEffort));

// 目录还没加载（state 为 null）：退到会话投影，显示内部 id，并且**如实说明**
const projectedOnly = describeModelState(null, { provider: 'p1', model: 'm2' }, pillNames());
deepEqual('模型格: 投影退路显示 provider/model', projectedOnly.segments.map((segment) => segment.text), ['p1', 'p1/m2']);
equal('模型格: 投影退路标为「内部 id」', projectedOnly.usingIds, true);
check('模型格: 投影退路悬停说明来源', projectedOnly.hover.includes(dict.zh.pillSourceRaw));

equal('模型格: 什么都不知道时不画', describeModelState(null, null, pillNames()), null);
equal('模型格: current 为空对象时不画', describeModelState({ current: null, groups: [] }, null, pillNames()), null);
equal('模型格: 坏输入不抛', describeModelState('nonsense', 42, pillNames()), null);

deepEqual('模型格: 投影取 next 优先', selectionOfProjection({ next: { provider: 'a', model: 'b' }, lastUsed: { provider: 'c', model: 'd' } }), { provider: 'a', model: 'b' });
deepEqual('模型格: next 为空时退 lastUsed', selectionOfProjection({ next: null, lastUsed: { provider: 'c', model: 'd', reasoningEffort: 'low' } }), { provider: 'c', model: 'd', reasoningEffort: 'low' });
equal('模型格: 投影缺失返回 null', selectionOfProjection(undefined), null);

// —— 挂载形状：list 槽里用我们自己的 id，不顶掉官方那条 ——
const dockEntry = fakeSlots.registrations.find((entry) => entry.options.name === 'conversation.composer.dock') ?? null;
check('模型格: 挂到了 conversation.composer.dock', dockEntry !== null);
equal('模型格: 用的是自己的 id（不覆盖官方 stats）', dockEntry === null ? null : dockEntry.options.id, 'model-usage');
check('模型格: 没有复用官方 id stats', dockEntry !== null && dockEntry.options.id !== 'stats');
equal('模型格: 排在官方那条之后', dockEntry === null ? null : dockEntry.options.order, 1);
check('模型格: 注册未抢 priority（并列共存，不是顶替）', dockEntry !== null && dockEntry.options.priority === undefined);
check('模型格: 重试有上限（不永久轮询官方内部服务）', Array.isArray(MODEL_RETRY_STEPS) && MODEL_RETRY_STEPS.length > 0 && MODEL_RETRY_STEPS.length <= 8);

/** 渲染 dock 那格一次，返回新增的文本。 */
function renderDock(entry, props) {
	const before = texts.length;
	renderNode(entry.component({ ...entry.options.inject('sess-1'), ...props }));
	return texts.slice(before).filter((text) => text !== '·');
}

// ctx.get 在这次 apply 的假 ctx 里没提供（= 服务不可用）→ 只有投影时也能渲染出内部 id
const dockProps = { useProjection: (key) => (key === 'modelSelection' ? { next: { provider: 'pv', model: 'md' } } : undefined) };
deepEqual('模型格: 无目录服务时用投影渲染内部 id 对', renderDock(dockEntry, dockProps), ['pv', 'pv/md']);
deepEqual('模型格: 投影也没有时整格不画', renderDock(dockEntry, { useProjection: () => undefined }), []);

// 开关：store 落盘 + 关掉后那一格**真的不渲染**（假 React 的 useState 在直接调用组件时
// 现场读 store，所以改完 store 再渲染一次就能看到效果）。
modelPillStore.set(false);
equal('模型格: 关掉的偏好写进 localStorage', storage.get('dsh.setting-pro.modelPill'), '0');
check('模型格: 关掉后读回来是 false', modelPillStore.get() === false);
deepEqual('模型格: 关掉后整格不渲染（那一行只剩官方内容）', renderDock(dockEntry, dockProps), []);
modelPillStore.set(true);
equal('模型格: 重新打开也落盘', storage.get('dsh.setting-pro.modelPill'), '1');
deepEqual('模型格: 重新打开后又出现', renderDock(dockEntry, dockProps), ['pv', 'pv/md']);
check('模型格: 默认开（localStorage 空时读回 true）', (() => {
	storage.delete('dsh.setting-pro.modelPill');
	// 重新物化一次模块：只有模块初始化才会重跑「读 localStorage 取默认值」那段。
	const fresh = clientDefinition.factory((spec) => (spec === 'react' ? fakeReact : (() => { throw new Error('unexpected require'); })()));
	return fresh.probe.modelPillStore.get() === true;
})());
check('模型格: 上次的选择会被读回来（默认值真的看 localStorage，不是恒为开）', (() => {
	storage.set('dsh.setting-pro.modelPill', '0');
	const fresh = clientDefinition.factory((spec) => (spec === 'react' ? fakeReact : (() => { throw new Error('unexpected require'); })()));
	return fresh.probe.modelPillStore.get() === false;
})());
storage.delete('dsh.setting-pro.modelPill');

// 目录服务可用那条路：假 service → directoryFor → store
{
	const snapshot = catalogState();
	const dirs = {
		directoryFor: () => ({
			store: { getSnapshot: () => snapshot, subscribe: () => () => {} },
			load: () => Promise.resolve()
		})
	};
	const secondDisposers = [];
	const secondSlots = createFakeSlots();
	clientModule.apply({
		get: (name) => (name === 'modelDirectories' ? dirs : undefined),
		effect: (fn) => {
			const disposer = fn();
			if (typeof disposer === 'function') secondDisposers.push(disposer);
			return disposer;
		},
		locale: { register: () => () => {}, bind: () => (key) => (dict.zh[key] ?? 'MISSING:' + key) },
		slots: secondSlots
	});
	const dock2 = secondSlots.registrations.find((entry) => entry.options.name === 'conversation.composer.dock');
	deepEqual('模型格: 目录可用时显示人类可读名',
		renderDock(dock2, { useProjection: () => undefined }), ['阿里云百炼', 'Qwen3 Max', '高']);

	// directoryFor 抛（session 未装配）不能把整格炸掉：退回投影
	const throwing = { directoryFor: () => { throw new Error('resolved no scope'); } };
	const thirdDisposers = [];
	const thirdSlots = createFakeSlots();
	clientModule.apply({
		get: () => throwing,
		effect: (fn) => {
			const disposer = fn();
			if (typeof disposer === 'function') thirdDisposers.push(disposer);
			return disposer;
		},
		locale: { register: () => () => {}, bind: () => (key) => (dict.zh[key] ?? 'MISSING:' + key) },
		slots: thirdSlots
	});
	const dock3 = thirdSlots.registrations.find((entry) => entry.options.name === 'conversation.composer.dock');
	deepEqual('模型格: directoryFor 抛错时不炸，退回投影',
		renderDock(dock3, { useProjection: (key) => (key === 'modelSelection' ? { next: { provider: 'zz', model: 'mm' } } : undefined) }),
		['zz', 'zz/mm']);
	for (const disposer of secondDisposers) disposer();
	for (const disposer of thirdDisposers) disposer();
}

// 纯文案防护：这一格绝不把任何文本当 HTML
check('模型格: 只用 createElement（不碰 innerHTML）', !clientSource.includes('innerHTML'));

// —— 界面那行：把「开关值」与「实际注册」分开说（客户端侧）——
const zhTools = dict.zh;
const tTools = (key) => zhTools[key];
equal('界面: 一致（开 + 已注册）', agentToolsSummary({ agentTools: true, agentToolsExposed: true, agentToolsNames: ['a', 'b', 'c'] }, tTools),
	zhTools.agentToolsOn + '（3）');
equal('界面: 一致（关 + 未注册）', agentToolsSummary({ agentTools: false, agentToolsExposed: false, agentToolsNames: [] }, tTools), zhTools.agentToolsOff);
equal('界面: 还没读到状态 → 说不知道（不是「未开放」）', agentToolsSummary(null, tTools), zhTools.agentToolsUnknown);
equal('界面: Host 半边没加载也说不知道', agentToolsSummary({ missing: true }, tTools), zhTools.agentToolsUnknown);
equal('界面: 老 Host 没这字段 → 不知道（不猜）', agentToolsSummary({ agentTools: undefined, agentToolsExposed: undefined }, tTools), zhTools.agentToolsUnknown);
check('界面: 开关与实际不一致时明确说没生效', (() => {
	const line = agentToolsSummary({ agentTools: true, agentToolsExposed: false, agentToolsError: 'dup name' }, tTools);
	return line === zhTools.agentToolsSkew + '：dup name';
})());
equal('界面: 不一致那行用错误色', agentToolsClass({ agentTools: true, agentToolsExposed: false }), 'dspro_error');
equal('界面: 一致那行用说明色', agentToolsClass({ agentTools: true, agentToolsExposed: true }), 'dspro_note');
equal('界面: 未知那行也用说明色（不吓唬人）', agentToolsClass(null), 'dspro_note');
// 复选框的勾选必须来自 /status 里的开关值。假 React 的 useState 只取初始值（status 恒为 null），
// checked 又不是文本，渲染层测不到这条绑定 —— 用源码断言钉住（和「排程按钮不再被禁用」同一种写法）。
check('界面: 复选框勾选状态读 /status 的 agentTools（不是常量、不是本地副本）',
	/checked: status !== null && status\.agentTools === true,/u.test(clientSource));
check('界面: 开关改动走 POST /setting-pro/agent-tools', clientSource.includes("opsPost(AGENT_TOOLS_URL, { enabled })"));

// 两半的 URL 字面必须一致（客户端拼的是路径串，改一边就得 404/SPA 兜底）
for (const [route, name] of [[ROUTE_AGENT_TOOLS, 'agent-tools'], [ROUTE_MACHINE, 'machine'], [ROUTE_VERSION, 'version']]) {
	check('两半 URL 一致: ' + name, clientSource.includes("'" + route + "'"), 'client.js 里没有 ' + route);
}


// —— 挂不上的那条路：声明时刻回调抛错，必须被我们兜住（官方通知循环不隔离异常）——
{
	const lateSlots = createFakeSlots({ deferInject: true, failDock: true });
	const lateDisposers = [];
	const lateModule = clientDefinition.factory((spec) => (spec === 'react' ? fakeReact : (() => { throw new Error('unexpected require'); })()));
	lateModule.apply({
		effect: (fn) => {
			const disposer = fn();
			if (typeof disposer === 'function') lateDisposers.push(disposer);
			return disposer;
		},
		locale: { register: () => () => {}, bind: () => (key) => (dict.zh[key] ?? 'MISSING:' + key) },
		slots: lateSlots
	});
	// inject 此刻还没跑（槽位未声明）：没挂上、也没报错
	check('模型格: 槽位未声明时先不挂（等声明）', lateModule.probe.modelPillState.mounted === false);
	const escaped = lateSlots.declare();
	check('模型格: 注册抛错时**没有**冒回槽位的通知循环（不连累别的插件）', escaped === null, String(escaped && escaped.message));
	check('模型格: 挂不上时 mounted 仍为 false', lateModule.probe.modelPillState.mounted === false);
	check('模型格: 挂不上时记下真实原因（设置页要显示它）', String(lateModule.probe.modelPillState.reason).includes('not declared'), lateModule.probe.modelPillState.reason);
	for (const disposer of lateDisposers) disposer();
}

// #endregion

// #region 19. 左侧栏宽度持久化（hook layout actions + localStorage）
// DSH 核心 layout 不持久化侧栏宽度；本插件在浏览器侧 hook panels.setSidebar/toggleSidebar。
{
	const probe = clientModule.probe;
	const KEY = probe.SIDEBAR_WIDTH_KEY;
	// 清理本区用到的 storage 键，避免受前面用例残留影响。
	storage.delete(KEY);

	check('侧栏宽度: KEY 是对外契约', KEY === 'dsh.setting-pro.sidebarWidth', KEY);
	equal('侧栏宽度: MIN 常量', probe.SIDEBAR_WIDTH_MIN, 264);
	equal('侧栏宽度: MAX 常量', probe.SIDEBAR_WIDTH_MAX, 420);
	equal('侧栏宽度: DEFAULT 常量', probe.SIDEBAR_WIDTH_DEFAULT, 280);

	// clamp
	equal('侧栏宽度: clamp 正常值', probe.clampSidebarWidth(300), 300);
	equal('侧栏宽度: clamp 四舍五入', probe.clampSidebarWidth(300.6), 301);
	equal('侧栏宽度: clamp 下限', probe.clampSidebarWidth(100), 264);
	equal('侧栏宽度: clamp 上限', probe.clampSidebarWidth(999), 420);
	equal('侧栏宽度: clamp 非数字返回 null', probe.clampSidebarWidth('abc'), null);
	equal('侧栏宽度: clamp NaN 返回 null', probe.clampSidebarWidth(NaN), null);
	// Number(null) 是 0 —— 以前会被夹成 264，于是「没有已存宽度」被当成「已存 264」并真的恢复成 264。
	equal('侧栏宽度: clamp null 返回 null（不被夹成 264）', probe.clampSidebarWidth(null), null);
	equal('侧栏宽度: clamp undefined 返回 null', probe.clampSidebarWidth(undefined), null);
	equal('侧栏宽度: clamp 空串返回 null', probe.clampSidebarWidth(''), null);
	equal('侧栏宽度: clamp 布尔返回 null', probe.clampSidebarWidth(true), null);
	equal('侧栏宽度: clamp 数字字符串照常解析', probe.clampSidebarWidth('330'), 330);

	// read/write
	equal('侧栏宽度: 无存储时 read 返回 null', probe.readSidebarWidth(), null);
	equal('侧栏宽度: write 正常值返回 clamped', probe.writeSidebarWidth(350), 350);
	equal('侧栏宽度: write 后 read 回来', probe.readSidebarWidth(), 350);
	equal('侧栏宽度: write 坏值返回 null 且不覆盖', probe.writeSidebarWidth('bad'), null);
	equal('侧栏宽度: 坏值写入后原值仍在', probe.readSidebarWidth(), 350);
	storage.set(KEY, 'not-a-number');
	equal('侧栏宽度: storage 坏数据 read 返回 null', probe.readSidebarWidth(), null);
	storage.delete(KEY);

	// readFrameSidebarWidth：需要 data-shell-bottom 的父节点带 gridTemplateColumns
	{
		const prevDoc = globalThis.document;
		const body = prevDoc.createElement('body');
		const frame = prevDoc.createElement('div');
		frame.style.gridTemplateColumns = '320px minmax(400px, 1fr) 0px';
		const bottom = prevDoc.createElement('div');
		bottom.setAttribute('data-shell-bottom', 'true');
		frame.appendChild(bottom);
		body.appendChild(frame);
		// 临时挂到当前 document.body 上
		const host = prevDoc.body || prevDoc.documentElement;
		host.appendChild(frame);
		equal('侧栏宽度: readFrameSidebarWidth 读第一列', probe.readFrameSidebarWidth(), 320);
		frame.style.gridTemplateColumns = '0px minmax(0px, 1fr) 0px';
		equal('侧栏宽度: readFrameSidebarWidth 读到 0（收起态）', probe.readFrameSidebarWidth(), 0);
		frame.remove();
	}

	// 回归：cordis 的 `ctx.layout` 在未 inject 时**抛** `cannot get property "layout" without inject`，
	// 写成 `ctx.layout || ctx.get('layout')` 会让抛错跳过兜底 —— 2026-12-09 真机 bug（探针全绿、localStorage 一直是 null）。
	{
		storage.set(KEY, '330');
		const calls = [];
		const panels = { setSidebar(px) { calls.push(['set', px]); }, toggleSidebar() { calls.push(['toggle']); } };
		const fakeCtx = {
			get layout() { throw new Error('cannot get property "layout" without inject'); },
			get(name) { return name === 'layout' ? { panels } : null; }
		};
		const handle = probe.startSidebarWidthPersistence(fakeCtx);
		check('侧栏宽度: ctx.layout 抛错时仍用 ctx.get 兜底', handle.state.hooked === true, JSON.stringify(handle.state));
		check('侧栏宽度: 兜底路径恢复用到 saved', calls.some((c) => c[0] === 'set' && c[1] === 330), JSON.stringify(calls));
		handle.dispose();
		storage.delete(KEY);
	}

	// 只读 actions 且没有 frame：记原因、不抛、不挂死
	{
		storage.delete(KEY);
		const panels = Object.freeze({ setSidebar() {}, toggleSidebar() {} });
		let threw = null;
		let handle = null;
		try {
			handle = probe.startSidebarWidthPersistence({ layout: { panels }, get() { return null; } });
		} catch (error) {
			threw = error;
		}
		check('侧栏宽度: 只读 panels 不抛错', threw === null, threw && threw.message);
		check('侧栏宽度: 只读 panels 记下原因', handle !== null && handle.state.hooked === false && typeof handle.state.reason === 'string' && handle.state.reason.length > 0, JSON.stringify(handle && handle.state));
		check('侧栏宽度: 无 frame 时没有 domMode', handle !== null && handle.state.domMode === false);
		handle && handle.dispose();
	}

	// 只读 actions + 有 frame：退回 DOM 观察（拖拽照样落盘，重开恢复调到 setSidebar）
	{
		storage.delete(KEY);
		const calls = [];
		const panels = Object.freeze({
			setSidebar(px) { calls.push(['set', px]); },
			toggleSidebar() { calls.push(['toggle']); }
		});
		const frame = globalThis.document.createElement('div');
		frame.style.gridTemplateColumns = '280px minmax(400px, 1fr) 0px';
		const bottom = globalThis.document.createElement('div');
		bottom.setAttribute('data-shell-bottom', 'true');
		frame.appendChild(bottom);
		const host = globalThis.document.body || globalThis.document.documentElement;
		host.appendChild(frame);

		const handle = probe.startSidebarWidthPersistence({ layout: { panels }, get() { return null; } });
		check('侧栏宽度: 只读 actions 退回 DOM 观察', handle.state.domMode === true && handle.state.mode === 'dom' && handle.state.hooked === false, JSON.stringify(handle.state));
		const watched = observedTargets.at(-1);
		check('侧栏宽度: DOM 观察挂在 frame 的 style 上',
			watched !== undefined && watched.observer !== undefined && watched.target === frame && Array.isArray(watched.options.attributeFilter) && watched.options.attributeFilter.includes('style'),
			JSON.stringify(watched && { targetIsFrame: watched.target === frame, options: watched.options }));

		// 模拟拖到 350：改 grid 再踹一次观察回调
		frame.style.gridTemplateColumns = '350px minmax(400px, 1fr) 0px';
		watched && watched.observer.callback();
		equal('侧栏宽度: DOM 兜底写入 storage', storage.get(KEY), '350');

		// 同值不重复写
		storage.set(KEY, '999');
		frame.style.gridTemplateColumns = '350px minmax(400px, 1fr) 0px';
		watched && watched.observer.callback();
		equal('侧栏宽度: DOM 兜底同值不重复写', storage.get(KEY), '999');

		// 收起（rail 56）→ 重开到默认 280：恢复已存宽度
		storage.set(KEY, '350');
		frame.style.gridTemplateColumns = '56px minmax(400px, 1fr) 0px';
		watched && watched.observer.callback();
		frame.style.gridTemplateColumns = '280px minmax(400px, 1fr) 0px';
		watched && watched.observer.callback();
		check('侧栏宽度: DOM 兜底重开恢复 saved',
			calls.some((c) => c[0] === 'set' && c[1] === 350),
			JSON.stringify(calls));

		handle.dispose();
		check('侧栏宽度: dispose 断开 DOM 观察', watched !== undefined && watched.observer.disconnected === true);
		frame.remove();
		storage.delete(KEY);
	}

	// hook: 直接提供 layout.panels，应立即 hook 并恢复已保存宽度
	{
		storage.set(KEY, '360');
		const calls = [];
		const panels = {
			setSidebar(px) { calls.push(['set', px]); },
			toggleSidebar() { calls.push(['toggle']); }
		};
		const frame = globalThis.document.createElement('div');
		frame.style.gridTemplateColumns = '280px minmax(400px, 1fr) 0px';
		const bottom = globalThis.document.createElement('div');
		bottom.setAttribute('data-shell-bottom', 'true');
		frame.appendChild(bottom);
		const host = globalThis.document.body || globalThis.document.documentElement;
		host.appendChild(frame);

		const fakeCtx = {
			layout: { panels },
			get() { return null; }
		};
		const handle = probe.startSidebarWidthPersistence(fakeCtx);
		check('侧栏宽度: 立即 hook 成功', handle.state.hooked === true, JSON.stringify(handle.state));
		check('侧栏宽度: layoutFound 标记', handle.state.layoutFound === true);
		// 恢复应调用 setSidebar(360)
		check('侧栏宽度: init 恢复调用 setSidebar(saved)',
			calls.some((c) => c[0] === 'set' && c[1] === 360),
			JSON.stringify(calls));
		check('侧栏宽度: restored 标记', handle.state.restored === true);

		// 拖拽 setSidebar 应持久化
		calls.length = 0;
		panels.setSidebar(300);
		check('侧栏宽度: setSidebar 仍调用原函数', calls.some((c) => c[0] === 'set' && c[1] === 300), JSON.stringify(calls));
		equal('侧栏宽度: 拖拽后写入 storage', storage.get(KEY), '300');

		handle.dispose();
		frame.remove();
	}
	// toggle 重开恢复：单独一组，精确控制 DOM 时序
	{
		storage.set(KEY, '340');
		const calls = [];
		const panels = {
			setSidebar(px) { calls.push(['set', px]); frame.style.gridTemplateColumns = px + 'px minmax(400px, 1fr) 0px'; },
			toggleSidebar() {
				calls.push(['toggle']);
				// 模拟宽屏重开：layout 把 sidebar 设回 280
				frame.style.gridTemplateColumns = '280px minmax(400px, 1fr) 0px';
			}
		};
		const frame = globalThis.document.createElement('div');
		frame.style.gridTemplateColumns = '340px minmax(400px, 1fr) 0px';
		const bottom = globalThis.document.createElement('div');
		bottom.setAttribute('data-shell-bottom', 'true');
		frame.appendChild(bottom);
		const host = globalThis.document.body || globalThis.document.documentElement;
		host.appendChild(frame);

		const handle = probe.startSidebarWidthPersistence({ layout: { panels }, get() { return null; } });
		calls.length = 0; // 清掉 init 恢复的调用
		panels.toggleSidebar();
		// fake window.setTimeout 调度到真实 globalThis.setTimeout(fn,0)，恢复是异步的
		await new Promise((r) => globalThis.setTimeout(r, 30));
		check('侧栏宽度: toggle 重开默认280后恢复 saved',
			calls.some((c) => c[0] === 'set' && c[1] === 340),
			JSON.stringify({ calls, saved: handle.state.saved, after: probe.readFrameSidebarWidth() }));
		handle.dispose();
		frame.remove();
	}

	// 没有已存宽度时**不许**恢复：否则会把官方默认的 280 改掉（null → 264 那条坑的现场）
	{
		storage.delete(KEY);
		const calls = [];
		const panels = { setSidebar(px) { calls.push(px); }, toggleSidebar() {} };
		const handle = probe.startSidebarWidthPersistence({ layout: { panels }, get() { return null; } });
		check('侧栏宽度: 无已存宽度时不恢复（不动官方默认）',
			calls.length === 0 && handle.state.restored === false, JSON.stringify(calls));
		handle.dispose();
	}

	// dispose 恢复原方法
	{
		storage.delete(KEY);
		const origSet = (px) => px;
		const origToggle = () => 't';
		const panels = { setSidebar: origSet, toggleSidebar: origToggle };
		const handle = probe.startSidebarWidthPersistence({ layout: { panels }, get() { return null; } });
		check('侧栏宽度: hook 后方法被替换', panels.setSidebar !== origSet);
		handle.dispose();
		check('侧栏宽度: dispose 恢复 setSidebar', panels.setSidebar === origSet);
		check('侧栏宽度: dispose 恢复 toggleSidebar', panels.toggleSidebar === origToggle);
	}

	// 双保险：包装成功**也**挂 DOM 观察（官方渲染万一用的不是被改写的这个对象，
	// storage 还得多一条路）；但已存同值时不重复写盘。
	{
		storage.delete(KEY);
		const calls = [];
		const panels = {
			setSidebar(px) { calls.push(['set', px]); },
			toggleSidebar() { calls.push(['toggle']); }
		};
		const frame = globalThis.document.createElement('div');
		frame.style.gridTemplateColumns = '280px minmax(400px, 1fr) 0px';
		const bottom = globalThis.document.createElement('div');
		bottom.setAttribute('data-shell-bottom', 'true');
		frame.appendChild(bottom);
		const host = globalThis.document.body || globalThis.document.documentElement;
		host.appendChild(frame);

		const handle = probe.startSidebarWidthPersistence({ layout: { panels }, get() { return null; } });
		check('侧栏宽度: hook 成功时也挂 DOM 观察（双保险）',
			handle.state.hooked === true && handle.state.domMode === true && handle.state.mode === 'hooks',
			JSON.stringify(handle.state));
		const watched = observedTargets.at(-1);
		// 拖拽走的是包装后的 setSidebar → storage 已写 330
		panels.setSidebar(330);
		equal('侧栏宽度: hooks 路径写入 storage', storage.get(KEY), '330');
		// 官方渲染跟着改成 330（值相同）→ 观察者不得再写一遍
		storage.set(KEY, '写脏了');
		frame.style.gridTemplateColumns = '330px minmax(400px, 1fr) 0px';
		watched && watched.observer.callback();
		equal('侧栏宽度: 观察者跳过已存同值（不双写）', storage.get(KEY), '写脏了');
		storage.set(KEY, '330');
		handle.dispose();
		frame.remove();
		storage.delete(KEY);
	}

	storage.delete(KEY);
}
// #endregion

if (failures.length > 0) {
	console.error('probe: ' + String(failures.length) + ' 项失败 / ' + String(passed + failures.length) + ' 项\n');
	for (const failure of failures) console.error('  ✗ ' + failure);
	process.exitCode = 1;
} else {
	console.log('probe: 全部通过（' + String(passed) + ' 项）');
}
