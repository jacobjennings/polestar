'use strict';
// The guide window's height (ui.heightMode, ui.maxHeight): "fit" (the default)
// follows the step up to the height; "fixed" is always the height, like any
// resizable window; "auto" grows into all the free room on screen (under its
// top edge; with Grow upward, over its bottom edge) less a margin and the class
// quest card. The grip on the moving edge and the Options row (a slider with a
// number field) set the height. Against the real Core + Theme + UI manifests
// and the fake Engine (tests/lua/stub_ui.lua).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { runAddon } = require('./helpers/lua');

const PRE = `
uistub.install()
stub.login()
local GF = Polestar.UI.GuideFrame
local CT = Polestar.UI.ClassToast
local F = PolestarGuideFrame
GetSpellTexture = function(id) return "Interface\\\\Icons\\\\spell-" .. id end
Polestar.Compat.GetMapName = function(id) return ({ [1411] = "Durotar", [1454] = "Orgrimmar" })[id] end
IsPlayerSpell = function() return false end
GetItemCount = function() return 0 end
Polestar.Compat.IsQuestCompleted = function() return false end
Polestar.Compat.IsOnQuest = function() return false end
local function G(t, f) f.t = t; return f end
local function q(t, id, title, npc, status) return G(t, { verb = t == "accept" and "Accept" or "Turn in", subject = title, subjectKind = "quest", quest = id, npcName = npc, status = status or "pending" }) end
local function add(g) uistub.guides[g.id] = g; table.insert(uistub.order, g.id) end
add({ id = "test/class/warlock", pack = "guides", title = "Warlock demons", category = "Class", classes = { "WARLOCK" }, minLevel = 1, maxLevel = 30,
	zone = 1411, zoneName = "Durotar", author = "Polestar", version = 1, steps = {
	{ title = "Ophek", goals = { q("accept", 1506, "Gan'rul's Summons", "Ophek") } },
	{ title = "Creature of the Void", goals = { q("turnin", 1506, "Gan'rul's Summons", "Gan'rul Bloodeye") } },
} })
-- A busy step: goals of mixed heights (one wraps), so a fixed scroll step lands mid-row.
local busy = {}
for i = 1, 14 do
	local subject = i % 4 == 0 and ("Scorpid Worker of the long dry gully past the ridge " .. i) or ("Mottled Boar " .. i)
	busy[#busy + 1] = G("kill", { verb = "Kill", subject = subject, subjectKind = "npc", npc = 3098 + i, progress = { cur = 0, max = 8 }, status = i == 12 and "active" or "pending" })
end
add({ id = "test/durotar", pack = "guides", title = "Durotar", faction = "Horde", category = "Leveling", minLevel = 1, maxLevel = 12,
	zone = 1411, zoneName = "Durotar", author = "Polestar", version = 1, steps = { { title = "Valley of Trials", goals = busy } } })
uistub.player.class, uistub.player.race, uistub.player.faction, uistub.player.level = "WARLOCK", "Orc", "Horde", 10
Polestar.Set("ui.wholeStep", true)
Polestar.Set("ui.maxHeight", 0.4)
uistub.setGuide("test/durotar", 1)
stub.advance(1)
local goals = GF.parts.goals
-- The stub does not lay frames out: the window's top edge at the top of the 1080 px screen, unless a test moves it.
F.GetTop = function() return 1080 end
-- A short step: one goal, far under any height (a class guide: its quest card shows and counts against the height).
local function short() uistub.setGuide("test/class/warlock", 1); stub.advance(1) end
`;

function run(script, { nameTargets = false } = {}) {
	const files = ['Core/Core.xml', 'Theme/Theme.xml', 'UI/UI.xml'];
	const stubs = ['stub_ui.lua'];
	if (nameTargets) {
		files.push('QoL/QoL.xml');
		stubs.push('stub_qol.lua');
	}
	return runAddon({
		stubs,
		addons: [{ name: 'Polestar', files }],
		// The secure holder stays visible out of combat in this geometry case.
		before: nameTargets ? 'function RegisterStateDriver() end' : '',
		script: PRE + script,
	}).emitted;
}

// The stub does not lay frames out: pin the window's top edge where the test says.
const TOP = `F.GetTop = function() return 460 end`;

test('the default (Follows the step) is as before: the slider sets the cap and a short step keeps the window short', () => {
	const [a, b, s] = run(`
		${TOP}
		emit({ mode = Polestar.Get("ui.heightMode"), cap = GF.CapHeight(), h = F:GetHeight() })
		Polestar.Set("ui.maxHeight", 0.9)
		emit({ cap = GF.CapHeight() })
		short()
		emit({ h = F:GetHeight(), cap = GF.CapHeight() })`);
	assert.equal(a.mode, 'fit');
	assert.equal(a.cap, 432, 'the share of the 1080 px screen, as before');
	assert.equal(b.cap, 972);
	assert.ok(s.h < s.cap - 100, 'a short step keeps the window short: ' + JSON.stringify(s));
});

test('Grow upward keeps a long expanded tip within the height and lets the whole body scroll (#3007)', () => {
	const [expanded, scrolled, fixed, collapsed] = run(`
		uistub.guides["test/durotar"].steps[1].note = string.rep("Look for the trail past the ridge. ", 90)
		Polestar.Set("ui.growUp", true)
		Polestar.Set("ui.barsBottom", true)
		Polestar.Set("ui.pos", { 100, 200 })
		Polestar.Set("ui.maxHeight", 0.3)
		Polestar.Set("ui.notesOpen", true)
		local scroll = GF.bodyScroll
		local function snap()
			local point, anchor = GF.parts.nav:GetPoint(1)
			return { h = F:GetHeight(), cap = GF.CapHeight() - CT.Reserved(),
				scroll = scroll and scroll:IsShown() or false, goalsScroll = goals.psOver,
				tip = GF.parts.tip:IsShown(), point = point, navOnStrip = anchor == GF.parts.strip }
		end
		emit(snap())
		if scroll then
			local before = scroll:GetVerticalScroll()
			for i = 1, 100 do stub.RunScript(scroll, "OnMouseWheel", -1) end
			emit({ before = before, offset = scroll:GetVerticalScroll(), range = scroll.psContent - scroll.psView })
		else
			emit({})
		end
		Polestar.Set("ui.heightMode", "fixed")
		emit(snap())
		Polestar.Set("ui.notesOpen", false)
		emit(snap())`);
	assert.ok(expanded.h <= expanded.cap + 0.5, JSON.stringify(expanded));
	assert.equal(expanded.tip, true);
	assert.equal(expanded.scroll, true);
	assert.equal(expanded.goalsScroll, false);
	assert.equal(expanded.point, 'BOTTOMLEFT');
	assert.equal(expanded.navOnStrip, true);
	assert.ok(scrolled.offset > scrolled.before, JSON.stringify(scrolled));
	assert.equal(scrolled.offset, scrolled.range, 'the end of the expanded content is reachable');
	assert.equal(fixed.h, fixed.cap);
	assert.equal(fixed.scroll, true);
	assert.equal(collapsed.h, collapsed.cap);
	assert.equal(collapsed.scroll, false);
	assert.equal(collapsed.goalsScroll, true);
});

const BODY_SCROLL = `
	local step = uistub.guides["test/durotar"].steps[1]
	step.note = string.rep("Look for the trail past the ridge. ", 45)
	Polestar.Set("ui.growUp", false)
	Polestar.Set("ui.barsBottom", false)
	Polestar.Set("ui.pos", { 100, 1000 })
	Polestar.Set("ui.maxHeight", 0.3)
	Polestar.Set("ui.notesOpen", true)
	local parts, scroll = GF.parts, GF.bodyScroll
`;

test('a class quest card and a scrolling guide body share Maximum height', () => {
	const [before, shown, dismissed] = run(`${BODY_SCROLL}
		F.GetBottom = function(self) return self:GetTop() - self:GetHeight() end
		uistub.player.level = 1 -- Only the card explicitly shown below should open.
		Polestar.Set("toasts.headsup.place", "below")
		local function snap()
			return { height = F:GetHeight(), cap = GF.CapHeight(), reserved = CT.Reserved(),
				scroll = scroll and scroll:IsShown() or false,
				view = scroll and scroll.psView, goalsScroll = goals.psOver }
		end
		emit(snap())
		CT.Show(1506)
		stub.advance(1)
		local out = snap()
		local _, anchor, _, _, y = CT.frame:GetPoint(1)
		out.onWindow = anchor == F
		out.cardAndGap = CT.frame:GetHeight() - y
		emit(out)
		CT.frame.Later:Click()
		stub.advance(1)
		emit(snap())`);
	assert.equal(before.height, before.cap);
	assert.equal(shown.onWindow, true);
	assert.ok(shown.reserved > 0);
	assert.equal(shown.reserved, shown.cardAndGap);
	assert.equal(shown.height + shown.reserved, shown.cap);
	assert.equal(shown.view, before.view - shown.reserved);
	assert.equal(shown.scroll, true);
	assert.equal(shown.goalsScroll, false);
	assert.deepEqual(dismissed, before);
});

test('with Grow upward off and bars on top, the body viewport scrolls below the navigator', () => {
	const [out] = run(`${BODY_SCROLL}
		local pin = F:GetPoint(1)
		local strip, stripTo, stripEdge = parts.strip:GetPoint(1)
		local nav, navTo, navEdge = parts.nav:GetPoint(1)
		local vp, vpTo, vpEdge = scroll:GetPoint(1)
		local _, _, _, _, pinY = F:GetPoint(1)
		stub.RunScript(scroll, "OnMouseWheel", -1)
		local _, _, _, _, afterY = F:GetPoint(1)
		emit({ pin = pin, sameY = pinY == afterY, height = F:GetHeight(), cap = GF.CapHeight(),
			strip = { strip, stripTo == F, stripEdge }, nav = { nav, navTo == parts.strip, navEdge },
			viewport = { vp, vpTo == parts.nav, vpEdge }, offset = scroll:GetVerticalScroll(),
			bodyInViewport = parts.body:GetParent() == scroll.Child })`);
	assert.equal(out.pin, 'TOPLEFT');
	assert.equal(out.sameY, true);
	assert.equal(out.height, out.cap);
	assert.deepEqual(out.strip, ['TOPLEFT', true, 'TOPLEFT']);
	assert.deepEqual(out.nav, ['TOPLEFT', true, 'BOTTOMLEFT']);
	assert.deepEqual(out.viewport, ['TOPLEFT', true, 'BOTTOMLEFT']);
	assert.equal(out.bodyInViewport, true);
	assert.ok(out.offset > 0);
});

test('Fixed puts the progress bar under the scrolling viewport when footAt is goals', () => {
	const [follow, edge, shortStep] = run(`${BODY_SCROLL}
		Polestar.Set("guideWindow.progress", true)
		Polestar.Set("ui.heightMode", "fixed")
		local function snap()
			local p, to, rp = parts.foot:GetPoint(1)
			return { shown = parts.foot:IsShown(), point = p, edge = rp, onViewport = to == scroll, onWindow = to == F,
				height = F:GetHeight(), cap = GF.CapHeight(), scroll = scroll:IsShown(), goalsScroll = goals.psOver }
		end
		Polestar.Set("ui.footAt", "goals")
		stub.RunScript(scroll, "OnMouseWheel", -1)
		emit(snap())
		Polestar.Set("ui.footAt", "edge")
		emit(snap())
		step.note, step.goals = nil, { busy[1] }
		Polestar.Set("ui.footAt", "goals")
		uistub.update()
		local p, to, rp = parts.foot:GetPoint(1)
		local strip = parts.strip:IsShown() and parts.strip:GetHeight() or 0
		emit({ point = p, onBody = to == parts.body, edge = rp, height = F:GetHeight(), cap = GF.CapHeight(),
			scroll = scroll:IsShown(), tail = F:GetHeight() - strip - parts.nav:GetHeight() - parts.foot:GetHeight() - parts.body:GetHeight() })`);
	assert.equal(follow.shown, true);
	assert.equal(follow.height, follow.cap);
	assert.equal(follow.scroll, true);
	assert.equal(follow.goalsScroll, false);
	assert.deepEqual([follow.point, follow.onViewport, follow.edge], ['TOPLEFT', true, 'BOTTOMLEFT']);
	assert.deepEqual(edge, { ...follow, point: 'BOTTOMLEFT', onViewport: false, onWindow: true });
	assert.deepEqual([shortStep.point, shortStep.onBody, shortStep.edge], ['TOPLEFT', true, 'BOTTOMLEFT']);
	assert.equal(shortStep.height, shortStep.cap);
	assert.equal(shortStep.scroll, false);
	assert.ok(shortStep.tail > 0, JSON.stringify(shortStep));
});

test('only whole rows in the scrolling body get name targets', () => {
	const [initial, moved] = run(`${BODY_SCROLL}
		-- The client stub records anchors without solving them. Resolve the
		-- rows against the real card offsets and the live body scroll position.
		local function place(row)
			function row:GetTop()
				local _, _, _, _, goalsY = goals:GetPoint(1)
				return scroll:GetTop() + parts.card.psAnchor[5] + goalsY
					- GF.ItemTop(self) + scroll:GetVerticalScroll()
			end
			function row:GetBottom() return self:GetTop() - self:GetHeight() end
			function row:GetWidth() return F:GetWidth() end
		end
		local items = GF.CardItems()
		for _, row in ipairs(items) do place(row) end
		local first, second, last = items[1], items[2], items[#items]
		local NT = Polestar.UI.NameTargets
		local function target(row)
			for _, button in ipairs(NT.buttons) do
				if button.psOwner == row and button:IsVisible() then return true end
			end
			return false
		end
		local function snap()
			return { first = target(first), second = target(second), last = target(last),
				partial = first:GetTop() > scroll:GetTop() and first:GetBottom() < scroll:GetTop() }
		end
		Polestar.Set("qol.guideNameTarget", true)
		Polestar.Widgets.ScrollTo(scroll, 0)
		emit(snap())
		Polestar.Widgets.ScrollTo(scroll, scroll:GetTop() - first:GetTop() + first:GetHeight() / 2)
		emit(snap())`, { nameTargets: true });
	assert.deepEqual(initial, { first: true, second: true, last: false, partial: false });
	assert.deepEqual(moved, { first: false, second: true, last: false, partial: true });
});

test('a progress update keeps manual body scroll until the step focus moves', () => {
	const [reading, refreshed, focused] = run(`${BODY_SCROLL}
		uistub.player.level = 1
		table.insert(busy, G("talk", { verb = "Talk to", subject = "Ophek", subjectKind = "npc",
			npc = 3294, npcName = "Ophek", status = "active" }))
		uistub.update()
		for i = 1, 100 do stub.RunScript(scroll, "OnMouseWheel", -1) end
		emit(scroll:GetVerticalScroll())
		busy[12].progress.cur = 1
		uistub.update()
		emit(scroll:GetVerticalScroll())
		for i = 1, #busy - 1 do busy[i].optional = true end
		uistub.update()
		stub.advance(1)
		local current
		for _, item in ipairs(GF.CardItems()) do
			if item.psGoal and item.psGoal.index == #busy then current = item end
		end
		local _, _, _, _, goalsY = goals:GetPoint(1)
		local y = -parts.card.psAnchor[5] - goalsY + GF.ItemTop(current)
		emit({ offset = scroll:GetVerticalScroll(), top = y, bottom = y + current:GetHeight(),
			view = scroll.psView, scroll = scroll:IsShown(), current = current.psRowInfo.current })`);
	assert.ok(reading > 0);
	assert.equal(refreshed, reading);
	assert.equal(focused.scroll, true);
	assert.equal(focused.current, true);
	assert.ok(focused.offset < refreshed);
	assert.ok(focused.top >= focused.offset - 0.5, JSON.stringify(focused));
	assert.ok(focused.bottom <= focused.offset + focused.view + 0.5, JSON.stringify(focused));
});

test('the body scrollbar stays visible while the guide is idle', () => {
	const [out] = run(`${BODY_SCROLL}
		uistub.player.level = 1
		stub.RunScript(scroll, "OnMouseWheel", -1)
		stub.advance(3)
		emit({ shown = scroll.Bar:IsShown(), alpha = scroll.Bar:GetAlpha() })`);
	assert.deepEqual(out, { shown: true, alpha: 1 });
});

test('a tall first whole item scrolls within the cap in the default layout', () => {
	const [out] = run(String.raw`
		local step = uistub.guides["test/durotar"].steps[1]
		busy[1].note = string.rep("Look for tracks near the rocks.\n", 8)
		step.note = string.rep("Follow the trail past the ridge.\n", 15)
		Polestar.Set("ui.maxHeight", 1)
		Polestar.Set("ui.notesOpen", true)
		uistub.update()
		local floor = GF.CARD.minView
		local chrome = F:GetHeight() - goals.psContentH
		-- Leave room for the goals floor, plus a few pixels, but less than
		-- the first row's height so wholeItems has no whole row to snap to.
		local room = floor + 2
		Polestar.Set("ui.maxHeight", (chrome + room) / UIParent:GetHeight())
		local item = GF.CardItems()[1]
		emit({ height = F:GetHeight(), cap = GF.CapHeight(), first = item:GetHeight(), floor = floor,
			room = room, actualRoom = GF.CapHeight() - chrome, goalsView = goals.psViewH,
			goalsScroll = goals.psOver, bodyScroll = GF.bodyScroll and GF.bodyScroll:IsShown() or false })`);
	assert.ok(Math.abs(out.actualRoom - out.room) < 0.5, JSON.stringify(out));
	assert.ok(out.first > out.room && out.first <= out.room + out.floor, JSON.stringify(out));
	assert.ok(out.height <= out.cap + 0.5, JSON.stringify(out));
	assert.ok(Math.abs(out.goalsView - out.actualRoom) < 0.5, JSON.stringify(out));
	assert.equal(out.goalsScroll, true);
	assert.equal(out.bodyScroll, false);
});

test('with an opened tip the goals area under the cap ends on a whole row, whether one row or three fit above 72 px', () => {
	const [out] = run(String.raw`
		local step = uistub.guides["test/durotar"].steps[1]
		step.note = string.rep("Follow the trail past the ridge.\n", 15)
		Polestar.Set("ui.maxHeight", 1)
		Polestar.Set("ui.notesOpen", true)
		uistub.update()
		local floor = GF.CARD.minView
		local chrome = F:GetHeight() - goals.psContentH
		local bad, capped = {}, 0
		-- From the floor up to a few rows of room: the cap crosses a row at
		-- some of these, and the rows that fit above it are under 72 px in
		-- the first of them. The area never ends inside a row.
		for room = floor, floor + 60, 4 do
			Polestar.Set("ui.maxHeight", (chrome + room) / UIParent:GetHeight())
			local view, content = goals.psViewH, goals.psContentH
			local whole = math.abs(content - view) < 0.5
			for _, item in ipairs(GF.CardItems()) do
				if math.abs(GF.ItemTop(item) - view) < 0.5 then whole = true end
			end
			if content > view + 0.5 then capped = capped + 1 end
			local cap = GF.CapHeight() - CT.Reserved()
			if not whole or F:GetHeight() > cap + 0.5 then
				bad[#bad + 1] = string.format("room %d: the area ends at %.1f of %.1f, the window is %.1f of %.1f",
					room, view, content, F:GetHeight(), cap)
			end
		end
		emit({ bad = table.concat(bad, "\n"), capped = capped })`);
	assert.equal(out.bad, '', 'the area ends on a whole row and the window stays within the height:\n' + out.bad);
	assert.ok(out.capped >= 10, 'the cap binds in the runs: ' + JSON.stringify(out));
});

test('Fixed: the window is the height, for a short step and a long one, and follows a new height', () => {
	const [shortStep, tall, longStep] = run(`
		Polestar.Set("ui.heightMode", "fixed")
		Polestar.Set("ui.maxHeight", 0.7)
		short()
		emit({ h = F:GetHeight(), cap = GF.CapHeight() - CT.Reserved(), over = goals.psOver })
		Polestar.Set("ui.maxHeight", 0.8)
		emit({ h = F:GetHeight(), cap = GF.CapHeight() - CT.Reserved() })
		Polestar.Set("ui.maxHeight", 0.5)
		uistub.setGuide("test/durotar", 1)
		stub.advance(1)
		emit({ h = F:GetHeight(), cap = GF.CapHeight() - CT.Reserved(), over = goals.psOver })`);
	assert.equal(shortStep.h, shortStep.cap, 'one goal, the window still the height: ' + JSON.stringify(shortStep));
	assert.equal(shortStep.over, false, 'nothing to scroll');
	assert.equal(tall.h, tall.cap, 'a new height resizes it: ' + JSON.stringify(tall));
	assert.equal(longStep.h, longStep.cap, 'a long step keeps the height: ' + JSON.stringify(longStep));
	assert.equal(longStep.over, true, 'and scrolls');
});

test('Fixed with Grow upward never passes the top of the screen (#666)', () => {
	const [c] = run(`
		Polestar.Set("ui.heightMode", "fixed")
		Polestar.Set("ui.maxHeight", 0.9)
		Polestar.Set("ui.growUp", true)
		Polestar.Set("ui.pos", { 100, 600 })
		emit({ h = F:GetHeight(), top = UIParent:GetTop() })`);
	assert.ok(c.h <= c.top - 600 + 0.5, 'the window ends at the top of the screen at most: ' + JSON.stringify(c));
});

test('Automatic: the cap is the room under the top edge less the margin, and the slider is ignored', () => {
	const [on, moved, fitted] = run(`
		${TOP}
		Polestar.Set("ui.maxHeight", 0.9)
		Polestar.Set("ui.heightMode", "auto")
		emit({ cap = GF.CapHeight(), h = F:GetHeight(), over = goals.psOver })
		F.GetTop = function() return 700 end
		Polestar.Set("ui.pos", { 100, 700 })
		emit({ cap = GF.CapHeight(), h = F:GetHeight() })
		Polestar.Set("ui.heightMode", "fit")
		emit({ cap = GF.CapHeight() })`);
	assert.equal(on.cap, 460 - 24);
	assert.equal(on.over, true, 'the busy step is longer than the room, so it scrolls');
	assert.ok(on.h <= on.cap + 0.5, JSON.stringify(on));
	assert.equal(moved.cap, 700 - 24, 'moving the window re-measures the room');
	assert.ok(moved.h > on.h + 1, 'and the window takes the room: ' + JSON.stringify([on, moved]));
	assert.equal(fitted.cap, 972, 'back to Follows the step, the slider rules');
});

test('Automatic with Grow upward: the room is the one over the pinned bottom edge', () => {
	const [c] = run(`
		Polestar.Set("ui.heightMode", "auto")
		Polestar.Set("ui.growUp", true)
		Polestar.Set("ui.pos", { 100, 200 })
		emit({ cap = GF.CapHeight(), point = (F:GetPoint(1)) })`);
	assert.equal(c.point, 'BOTTOMLEFT');
	assert.equal(c.cap, 1080 - 200 - 24);
});

test('Automatic: the class card still comes off the room', () => {
	const [before, shown, gone] = run(`
		${TOP}
		Polestar.Set("ui.maxHeight", 0.9)
		Polestar.Set("ui.heightMode", "auto")
		emit({ h = F:GetHeight(), cap = GF.CapHeight() })
		CT.Show(1506)
		stub.advance(1)
		local _, _, _, _, y = CT.frame:GetPoint(1)
		emit({ h = F:GetHeight(), cap = GF.CapHeight(), card = CT.frame:GetHeight(), y = math.abs(y) })
		CT.frame.Later:Click()
		stub.advance(1)
		emit({ h = F:GetHeight() })`);
	assert.ok(before.h <= before.cap + 0.5, JSON.stringify(before));
	assert.ok(shown.h + shown.y + shown.card <= shown.cap + 0.5, `window, gap and card keep to the room: ${JSON.stringify(shown)}`);
	assert.ok(shown.h < before.h - 0.5, 'the goals give up the room the card takes');
	assert.ok(Math.abs(gone.h - before.h) < 0.5, 'dismissed, the window takes it back');
});

test('Automatic near the bottom of the screen keeps a floor of 30% of it', () => {
	const [c] = run(`
		F.GetTop = function() return 100 end
		Polestar.Set("ui.heightMode", "auto")
		emit({ cap = GF.CapHeight() })`);
	assert.equal(c.cap, 324);
});

test('setting a height under Automatic switches to Fixed; under the other modes the mode stays', () => {
	const [auto, fit] = run(`
		Polestar.Set("ui.heightMode", "auto")
		Polestar.Set("ui.maxHeight", 0.7)
		emit({ mode = Polestar.Get("ui.heightMode"), cap = GF.CapHeight() })
		Polestar.Set("ui.heightMode", "fit")
		Polestar.Set("ui.maxHeight", 0.6)
		emit({ mode = Polestar.Get("ui.heightMode") })`);
	assert.equal(auto.mode, 'fixed');
	assert.equal(auto.cap, 756);
	assert.equal(fit.mode, 'fit');
});

// The grip on the window's moving edge: a drag sets the height too.
// The cursor y runs up the screen, as in the game.
const DRAG = `
local grip = GF.grip
local function drag(x0, y0, x1, y1)
	stub.cursor = { x0, y0 }
	stub.RunScript(grip, "OnMouseDown", "LeftButton")
	stub.cursor = { x1, y1 }
	stub.RunScript(grip, "OnUpdate", 0)
end
local function drop() stub.RunScript(grip, "OnMouseUp", "LeftButton") end
local function gripAt() local p, rel, rp = grip:GetPoint(1); return { p = p, rp = rp, onF = rel == F } end
`;

test('the grip sits on the edge that moves while it drags the height: with Grow upward just over the top right under Fixed and Automatic; under Follows the step it keeps the bottom-right corner and widens the window', () => {
	const [down, fit, fitDrag, fixed, auto, back] = run(`${DRAG}
		emit(gripAt())
		Polestar.Set("ui.growUp", true)
		emit(gripAt())
		drag(500, 600, 560, 600)
		drop()
		emit({ w = F:GetWidth(), saved = Polestar.Get("ui.width") })
		Polestar.Set("ui.heightMode", "fixed")
		emit(gripAt())
		Polestar.Set("ui.heightMode", "auto")
		emit(gripAt())
		Polestar.Set("ui.heightMode", "fit")
		emit(gripAt())`);
	assert.deepEqual(down, { p: 'BOTTOMRIGHT', rp: 'BOTTOMRIGHT', onF: true });
	assert.deepEqual(fit, down, 'Follows the step (the default) with Grow upward: the grip sets the width alone and stays in the corner');
	assert.deepEqual(fitDrag, { w: 400, saved: 400 }, 'and a drag of it widens the window');
	assert.deepEqual(fixed, { p: 'BOTTOMRIGHT', rp: 'TOPRIGHT', onF: true });
	assert.deepEqual(auto, fixed);
	assert.deepEqual(back, down);
});

test('Fixed: dragging the grip down sets the height by how far it moved, the top edge pinned, the line shows it, and ui.maxHeight is written on release', () => {
	const [mid, done] = run(`${DRAG}
		Polestar.Set("ui.heightMode", "fixed")
		drag(500, 600, 500, 500)
		local line = GF.limitLine
		emit({ max = Polestar.Get("ui.maxHeight"), cap = GF.CapHeight(), line = line:IsShown(), text = line.Text:GetText() })
		drop()
		emit({ line = line:IsShown(), max = Polestar.Get("ui.maxHeight") })`);
	assert.equal(mid.cap, 532, 'the 432 px height grew by the 100 px drag');
	assert.equal(mid.max, 0.4, 'nothing written while dragging: ' + JSON.stringify(mid));
	assert.equal(mid.line, true);
	assert.equal(mid.text, '532 px');
	assert.equal(done.line, false, 'the line goes away on release');
	assert.ok(Math.abs(done.max - 532 / 1080) < 1e-6, 'and the height stays');
});

test('Fixed: the window follows the grip while it is dragged, even on a short step', () => {
	const [c] = run(`${DRAG}
		Polestar.Set("ui.heightMode", "fixed")
		short()
		drag(500, 600, 500, 500)
		emit({ h = F:GetHeight(), cap = GF.CapHeight(), card = CT.Reserved() })
		drop()`);
	assert.equal(c.cap, 532);
	assert.equal(c.h + c.card, 532, 'the window itself is resized: ' + JSON.stringify(c));
});

test('with Grow upward the height grows by dragging up, and the line sits over the pinned bottom edge', () => {
	const [c] = run(`${DRAG}
		Polestar.Set("ui.heightMode", "fixed")
		Polestar.Set("ui.growUp", true)
		Polestar.Set("ui.pos", { 100, 200 })
		drag(500, 600, 500, 700)
		local _, _, _, _, y = GF.limitLine:GetPoint(1)
		emit({ cap = GF.CapHeight(), point = (GF.limitLine:GetPoint(1)), y = y })
		drop()`);
	assert.equal(c.cap, 532);
	assert.equal(c.point, 'BOTTOMLEFT');
	assert.equal(c.y, 532);
});

test('the height stays between 30% and 100% of the screen', () => {
	const [lo, hi] = run(`${DRAG}
		Polestar.Set("ui.heightMode", "fixed")
		drag(500, 600, 500, 900)
		drop()
		emit({ max = Polestar.Get("ui.maxHeight") })
		drag(500, 600, 500, -900)
		drop()
		emit({ max = Polestar.Get("ui.maxHeight") })`);
	assert.equal(lo.max, 0.3);
	assert.equal(hi.max, 1);
});

test('Fixed: only a vertical drag changes the height; a sideways one leaves it as it was', () => {
	const [c] = run(`${DRAG}
		Polestar.Set("ui.heightMode", "fixed")
		drag(500, 600, 560, 601)
		emit({ max = Polestar.Get("ui.maxHeight"), w = F:GetWidth() })
		drop()`);
	assert.equal(c.max, 0.4);
	assert.ok(c.w > 340, 'the width still follows: ' + c.w);
});

test('a vertical drag under Automatic switches to Fixed from the room it had; a sideways drag does not', () => {
	const [side, vert] = run(`${DRAG}
		${TOP}
		Polestar.Set("ui.heightMode", "auto")
		drag(500, 600, 560, 600)
		emit({ mode = Polestar.Get("ui.heightMode") })
		drop()
		drag(500, 600, 500, 700)
		emit({ mode = Polestar.Get("ui.heightMode"), cap = GF.CapHeight() })
		drop()`);
	assert.equal(side.mode, 'auto');
	assert.equal(vert.mode, 'fixed');
	assert.equal(vert.cap, 460 - 24 - 100, 'it starts from the room Automatic had');
});

test('Lock window locks the height drag too', () => {
	const [c] = run(`${DRAG}
		Polestar.Set("ui.locked", true)
		drag(500, 600, 500, 400)
		emit({ max = Polestar.Get("ui.maxHeight"), line = GF.limitLine and GF.limitLine:IsShown() or false, grip = GF.grip:IsShown() })`);
	assert.equal(c.max, 0.4);
	assert.equal(c.line, false);
	assert.equal(c.grip, false);
});

test('Follows the step (the default): the grip sets the width alone, whatever the vertical drift', () => {
	const [mid, done] = run(`${DRAG}
		drag(500, 600, 560, 500)
		emit({ max = Polestar.Get("ui.maxHeight"), cap = GF.CapHeight(), line = GF.limitLine and GF.limitLine:IsShown() or false, w = F:GetWidth() })
		drop()
		emit({ max = Polestar.Get("ui.maxHeight"), mode = Polestar.Get("ui.heightMode") })`);
	assert.equal(mid.max, 0.4);
	assert.equal(mid.cap, 432, 'the height cap stays put');
	assert.equal(mid.line, false, 'no height line');
	assert.ok(mid.w > 340, 'the width follows: ' + mid.w);
	assert.deepEqual(done, { max: 0.4, mode: 'fit' });
});

test('Fixed never runs off the bottom of the screen: capped by the room under its top edge, as Automatic', () => {
	const [c] = run(`
		F.GetTop = function() return 600 end
		Polestar.Set("ui.heightMode", "fixed")
		Polestar.Set("ui.maxHeight", 0.8)
		emit({ cap = GF.CapHeight(), h = F:GetHeight() + CT.Reserved() })`);
	assert.equal(c.cap, 600 - 24, 'not the 864 px of 80%');
	assert.ok(c.h <= c.cap, JSON.stringify(c));
});

test('with the class quest card up, the line shows the height the window can reach: the cap less the card', () => {
	const [c] = run(`${DRAG}
		Polestar.Set("ui.heightMode", "fixed")
		short()
		-- Room for the card under the window, which stands at the top of the screen.
		F.GetBottom = function(self) return self:GetTop() - self:GetHeight() end
		CT.Show(1506)
		stub.advance(1)
		drag(500, 600, 500, 500)
		local _, _, _, _, y = GF.limitLine:GetPoint(1)
		emit({ cap = GF.CapHeight(), card = CT.Reserved(), y = y, text = GF.limitLine.Text:GetText() })
		drop()`);
	assert.ok(c.card > 0, 'the card is up: ' + JSON.stringify(c));
	assert.equal(c.y, -(c.cap - c.card));
	assert.equal(c.text, (c.cap - c.card) + ' px');
});

// The Options row on the height (#2542): the slider shows the pixels and the
// share; a click on the number types a height in pixels (W.EditSliderValue).
const ROWS = `
Polestar.UI.ShowOptions("guidewindow")
Polestar.UI.Options.Select("guidewindow", Polestar.L["Window"])
local function find(f, key, out) for _, c in ipairs({ f:GetChildren() }) do if c.psPath == key then out[#out + 1] = c end find(c, key, out) end return out end
local function rowOf(key) for _, r in ipairs(find(UIParent, key, {})) do if rawget(r, "Slider") then return r end end end
local slider = rowOf("ui.maxHeight")
local function typeIn(text)
	slider.ValueHit:Click()
	local e = slider.Entry
	e:SetText(text)
	stub.RunScript(e, "OnEnterPressed")
	stub.RunScript(e, "OnEditFocusLost")
end
`;

test('the height reads in pixels and as a share; a click on it types the pixels, applied on Enter and kept in range', () => {
	const [start, b, px, lo, hi] = run(`${ROWS}
		emit({ label = slider.Value:GetText() })
		typeIn("600")
		emit({ max = Polestar.Get("ui.maxHeight"), label = slider.Value:GetText(), slider = slider.Slider:GetValue() })
		typeIn("540 px")
		emit({ max = Polestar.Get("ui.maxHeight") })
		typeIn("50")
		emit({ max = Polestar.Get("ui.maxHeight"), label = slider.Value:GetText() })
		typeIn("5000")
		emit({ max = Polestar.Get("ui.maxHeight"), label = slider.Value:GetText() })`);
	assert.match(start.label, /^432 px .* 40%$/, start.label);
	assert.ok(Math.abs(b.max - 600 / 1080) < 1e-9, String(b.max));
	assert.match(b.label, /^600 px .* 56%$/, b.label);
	assert.ok(Math.abs(b.slider - 600 / 1080) < 1e-9, 'the slider follows');
	assert.ok(Math.abs(px.max - 540 / 1080) < 1e-9, '"540 px" reads as pixels');
	assert.equal(lo.max, 0.3);
	assert.match(lo.label, /^324 px/, 'the corrected value is shown');
	assert.equal(hi.max, 1);
	assert.match(hi.label, /^1080 px/);
});

test('a height between two 1% steps (402 px) is kept and still reads 402 px; a share typed with its sign reads as one', () => {
	const [c, share] = run(`${ROWS}
		typeIn("402")
		emit({ label = slider.Value:GetText(), max = Polestar.Get("ui.maxHeight") })
		typeIn("45%")
		emit({ max = Polestar.Get("ui.maxHeight") })`);
	assert.ok(Math.abs(c.max - 402 / 1080) < 1e-9, 'the typed height is kept: ' + c.max);
	assert.match(c.label, /^402 px .* 37%$/, c.label);
	assert.equal(share.max, 0.45);
});

test('Escape, an empty or a non-numeric entry keeps the height', () => {
	const [esc, empty, junk] = run(`${ROWS}
		slider.ValueHit:Click()
		slider.Entry:SetText("900")
		stub.RunScript(slider.Entry, "OnEscapePressed")
		stub.RunScript(slider.Entry, "OnEditFocusLost")
		emit({ max = Polestar.Get("ui.maxHeight"), label = slider.Value:GetText() })
		typeIn("")
		emit({ max = Polestar.Get("ui.maxHeight"), label = slider.Value:GetText() })
		typeIn("abc")
		emit({ max = Polestar.Get("ui.maxHeight"), label = slider.Value:GetText() })`);
	for (const r of [esc, empty, junk]) {
		assert.equal(r.max, 0.4);
		assert.match(r.label, /^432 px/);
	}
});

test('the number follows a drag of the grip, and typing a height under Automatic switches to Fixed', () => {
	const [dragged, typed] = run(`${DRAG}${ROWS}
		Polestar.Set("ui.heightMode", "fixed")
		drag(500, 600, 500, 500)
		drop()
		emit({ label = slider.Value:GetText() })
		Polestar.Set("ui.heightMode", "auto")
		typeIn("700")
		emit({ mode = Polestar.Get("ui.heightMode"), max = Polestar.Get("ui.maxHeight") })`);
	assert.match(dragged.label, /^532 px/, dragged.label);
	assert.equal(typed.mode, 'fixed');
	assert.ok(Math.abs(typed.max - 700 / 1080) < 1e-9);
});

test('another slider reads a typed value as before, on its own terms and step', () => {
	const [c] = run(`${ROWS}
		local other = rowOf("ui.width")
		other.ValueHit:Click()
		other.Entry:SetText("401")
		stub.RunScript(other.Entry, "OnEnterPressed")
		emit({ width = Polestar.Get("ui.width"), parse = rawget(other, "psParse") ~= nil })`);
	assert.equal(c.parse, false);
	assert.equal(c.width, 400, 'on the width slider\'s 10 px step');
});

// The client's own coordinates (#1067's pixels): UIParent is 768 / uiScale units high at effective scale uiScale
// on every screen, so its height times its scale is always 768; the screen's pixels are GetPhysicalScreenSize's.
// The stub's UIParent (1080 high at scale 1 on a 1080 px screen) is a world where the two agree.
function onScreen(w, h, uiScale, script) {
	return runAddon({
		stubs: ['stub_ui.lua'],
		addons: [{ name: 'Polestar', files: ['Core/Core.xml', 'Theme/Theme.xml', 'UI/UI.xml'] }],
		script: `function GetPhysicalScreenSize() return ${w}, ${h} end
UIParent.height = 768 / ${uiScale}; UIParent.width = 768 / ${uiScale} * ${w / h}; UIParent:SetScale(${uiScale})
${PRE}
F.GetTop = function() return UIParent:GetHeight() end
-- The window's height in the screen's pixels.
local function capPx() return GF.CapHeight() * F:GetEffectiveScale() * select(2, GetPhysicalScreenSize()) / 768 end
${script}`,
	}).emitted;
}

test('the height reads and types the screen\'s own pixels at any UI scale: 432 px is 40% of 1080p, 540 px draws 540 on 1080p and 1440p', () => {
	for (const [w, h] of [[1920, 1080], [2560, 1440]]) {
		for (const ui of [1, 0.64, 768 / h]) {
			const what = `${w}x${h} at UI scale ${ui}`;
			const [start, typed] = onScreen(w, h, ui, `${ROWS}
				emit({ label = slider.Value:GetText(), px = capPx() })
				typeIn("540")
				stub.advance(1)
				emit({ label = slider.Value:GetText(), max = Polestar.Get("ui.maxHeight"), px = capPx() })`);
			assert.ok(Math.abs(start.px - 0.4 * h) < 1e-6, `${what}: 40% draws ${start.px}`);
			assert.match(start.label, new RegExp(`^${Math.round(0.4 * h)} px .* 40%$`), `${what}: ${start.label}`);
			assert.ok(Math.abs(typed.max - 540 / h) < 1e-9, `${what}: ${typed.max}`);
			assert.ok(Math.abs(typed.px - 540) < 1e-6, `${what}: typing 540 draws ${typed.px}`);
			assert.match(typed.label, /^540 px/, `${what}: ${typed.label}`);
		}
	}
});

test('the grip\'s line names the screen\'s pixels at any UI scale, and the height it leaves reads the same', () => {
	for (const [w, h, ui] of [[1920, 1080, 0.64], [2560, 1440, 768 / 1440]]) {
		const what = `${w}x${h} at UI scale ${ui}`;
		const [mid, done] = onScreen(w, h, ui, `${DRAG}${ROWS}
			Polestar.Set("ui.heightMode", "fixed")
			drag(500, 600, 500, 500)
			emit({ text = GF.limitLine.Text:GetText(), px = capPx() })
			drop()
			stub.advance(1)
			emit({ label = slider.Value:GetText(), max = Polestar.Get("ui.maxHeight"), px = capPx() })`);
		const px = Number(mid.text.match(/^(\d+) px$/)[1]);
		assert.ok(Math.abs(mid.px - px) <= 0.5, `${what}: the line says ${mid.text}, the window is ${mid.px}`);
		assert.ok(px > 0.4 * h, `${what}: the drag grew it: ${mid.text}`);
		assert.ok(Math.abs(done.max - px / h) < 1e-9, `${what}: ${done.max}`);
		assert.match(done.label, new RegExp(`^${px} px`), `${what}: ${done.label}`);
	}
});

// Fixed with the progress bar under the last goal (ui.footAt "goals", the default) or on the edge.
const ANCHORS = `
local foot, body = GF.parts.foot, GF.parts.body
local function at(f) local p, rel, rp = f:GetPoint(1); return { p = p, rp = rp, rel = rel == F and "F" or rel == body and "body" or rel == foot and "foot" or "other" } end
local function snap() return { h = F:GetHeight(), cap = GF.CapHeight() - CT.Reserved(), body = body:GetHeight(), foot = at(foot), bodyAt = at(body) } end
`;

test('Fixed: on a short step the progress bar sits right under the last goal, the free room below it, the window still the height', () => {
	const [c] = run(`${ANCHORS}
		Polestar.Set("ui.heightMode", "fixed")
		Polestar.Set("ui.maxHeight", 0.8)
		short()
		emit(snap())`);
	assert.deepEqual(c.foot, { p: 'TOPLEFT', rp: 'BOTTOMLEFT', rel: 'body' }, 'the bar hangs from the goals');
	assert.equal(c.h, c.cap, 'the window keeps its height: ' + JSON.stringify(c));
	assert.ok(c.body < c.cap - 200, 'the goals keep to their own height: ' + JSON.stringify(c));
});

test('Fixed with Grow upward: the goals sit on the bar at the pinned bottom edge, the free room above them', () => {
	const [c] = run(`${ANCHORS}
		Polestar.Set("ui.heightMode", "fixed")
		Polestar.Set("ui.maxHeight", 0.8)
		Polestar.Set("ui.growUp", true)
		short()
		emit(snap())`);
	assert.deepEqual(c.foot, { p: 'BOTTOMLEFT', rp: 'BOTTOMLEFT', rel: 'F' }, 'the bar on the pinned edge');
	assert.deepEqual(c.bodyAt, { p: 'BOTTOMLEFT', rp: 'TOPLEFT', rel: 'foot' }, 'the goals on the bar');
	assert.equal(c.h, c.cap);
});

test('Fixed with the bar on the edge, and Follows the step: the bar on the window edge as before', () => {
	const [edge, fit] = run(`${ANCHORS}
		Polestar.Set("ui.heightMode", "fixed")
		Polestar.Set("ui.maxHeight", 0.8)
		Polestar.Set("ui.footAt", "edge")
		short()
		emit(snap())
		Polestar.Set("ui.footAt", "goals")
		Polestar.Set("ui.heightMode", "fit")
		emit(snap())`);
	assert.deepEqual(edge.foot, { p: 'BOTTOMLEFT', rp: 'BOTTOMLEFT', rel: 'F' });
	assert.equal(edge.h, edge.cap);
	assert.deepEqual(fit.foot, { p: 'BOTTOMLEFT', rp: 'BOTTOMLEFT', rel: 'F' }, 'Follows the step is unchanged');
	assert.deepEqual(fit.bodyAt.rel, 'other', 'the goals under the step bar, as before');
});
