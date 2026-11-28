'use strict';
// The settings window's rows (addon/Polestar/Theme/Widgets.lua W.CompactRow
// and W.LayoutCompact, laid out in pairs by addon/Polestar_Options/UI/
// Options.lua): a label too long for its half wraps to a second line before
// it is cut, and the half beside it stands as tall, so the two hairlines
// meet. Against the real addon's modules and the fakes of tests/lua/stub_ui.lua.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { runAddon } = require('./helpers/lua');

const ALL = ['Core/Core.xml', 'Theme/Theme.xml', 'Nav/Nav.xml', 'Quests/Quests.xml', 'Gear/Gear.xml', 'Maps/Maps.xml',
	'QoL/QoL.xml', 'Lookup/Lookup.xml', 'Dungeons/Dungeons.xml', 'UI/UI.xml', 'Rares/Rares.xml'];

// Opens the settings window on a test page (its controls: `controls`, Lua)
// after `before` (Lua), then runs `script` (Lua, `O` the window, `rows` the
// page's rows by key) and returns what it emits.
function onPage(controls, script, before = '') {
	return runAddon({
		stubs: ['stub_ui.lua'],
		addons: [{ name: 'Polestar', files: ALL }],
		script: `Polestar.UI.LoadOptions()
			uistub.install()
			stub.login()
			${before}
			assert(Polestar.RegisterOptions({ page = "Rows", key = "rows", tab = "Tab", section = "Section", controls = ${controls} }))
			Polestar.UI.ShowOptions("rows")
			local O = Polestar.UI.Options
			local rows = O.Controls("rows", "Tab")
			${script}`,
	}).emitted[0];
}

const LONG = 'A setting name long enough to need a second line';

test('Forever puts grouped section titles inside the box and aligns child slider tracks', () => {
	const out = onPage(`{
		{ kind = "slider", key = "ui.scale", label = "Scale", min = 0.6, max = 1.6, step = 0.05, format = "%.2f" },
		{ kind = "toggle", key = "ui.locked", label = "Switch", children = {
			{ kind = "slider", key = "ui.guideTextSize", label = "Text size", min = 0.6, max = 1.6, step = 0.05, format = "%.2f" },
		} },
	}`, `
		O.Select("rows", "Tab")
		local function rowByKey(key)
			for control, row in pairs(O.view.cache) do
				if control.key == key then return row end
			end
		end
		local function trackLeft(row)
			local _, _, _, x = row:GetPoint(1)
			local _, _, _, valueX = row.Value:GetPoint(1)
			local _, _, _, trackX = row.Slider:GetPoint(1)
			return x + row:GetWidth() + valueX - row.Value:GetWidth() + trackX - row.Slider:GetWidth()
		end
		local function geometry()
			local card
			for _, candidate in ipairs(O.view.cards) do
				if candidate:IsShown() and candidate.psName == "Section" then card = candidate end
			end
			local title = card.Legend
			local point, relative, relativePoint, _, top = title:GetPoint(1)
			local regular, child = rowByKey("ui.scale"), rowByKey("ui.guideTextSize")
			return {
				headerTop = top, headerBottom = top - title:GetHeight(), rowsTop = -card.RowsTop,
				anchoredToBox = point == "TOPLEFT" and relative == card and relativePoint == "TOPLEFT",
				borderMask = title.TitleGround:IsShown(), childShown = child:IsShown(),
				indent = select(4, child:GetPoint(1)) - select(4, regular:GetPoint(1)),
				trackDelta = trackLeft(child) - trackLeft(regular),
			}
		end
		local forever = geometry()
		Polestar.Set("ui.locked", false)
		local hidden = not rowByKey("ui.guideTextSize"):IsShown()
		Polestar.Set("ui.locked", true)
		Polestar.Set("ui.skin", "blizzard")
		local blizzard = geometry()
		Polestar.Set("ui.skin", "forever")
		emit({ forever = forever, blizzard = blizzard, restored = geometry(), hidden = hidden })`, `
		UIParent:SetSize(1920, 1080)
		PolestarDB.optionsLayout = "grouped"
		Polestar.Set("ui.skin", "forever")
		Polestar.Set("ui.optionsSize", { 1460, 800 })
		Polestar.Set("ui.locked", true)
	`);
	assert.equal(out.forever.anchoredToBox, true);
	assert.ok(out.forever.headerTop < 0, 'the title and its header sit inside the card');
	assert.ok(out.forever.headerBottom > out.forever.rowsTop, 'the header clears the body rows');
	assert.equal(out.forever.borderMask, false, 'the inset title leaves the top edge intact');
	assert.equal(out.forever.childShown, true);
	assert.ok(out.forever.indent > 0, 'the child label stays indented in its column');
	assert.equal(out.forever.trackDelta, 0, 'the child track aligns with the regular track');
	assert.equal(out.hidden, true, 'the parent still hides the child when switched off');
	assert.ok(out.blizzard.headerTop > 0, 'Blizzard keeps the title on the top edge');
	assert.equal(out.blizzard.borderMask, true);
	assert.equal(out.blizzard.trackDelta, out.blizzard.indent, 'Blizzard keeps the child track indented');
	assert.deepEqual(out.restored, out.forever, 'switching back restores Forever geometry in the open window');
});

test('Forever aligns child controls with peers in both columns and keeps the child labels indented', () => {
	const out = onPage(`{
		{ kind = "toggle", key = "ui.compact", label = "Peer switch" },
		{ kind = "dropdown", key = "nav.distanceUnit", label = "Peer dropdown", choices = { { value = "yards" } } },
		{ kind = "color", key = "guideWindow.targetBarColor", label = "Peer colour" },
		{ kind = "button", label = "Peer action", button = "Run", onClick = function() end },
		{ kind = "toggle", key = "ui.locked", label = "Parent", children = {
			{ kind = "toggle", key = "ui.growUp", label = "Child switch" },
			{ kind = "dropdown", key = "nav.lineStyle", label = "Child dropdown", choices = { { value = "line" } } },
			{ kind = "color", key = "guideWindow.progressColor", label = "Child colour" },
			{ kind = "button", label = "Child action", button = "Run", onClick = function() end },
		} },
	}`, `
		O.Select("rows", "Tab")
		local function x(frame)
			return select(4, frame:GetPoint(1))
		end
		-- Compact controls are anchored by their right edge. The colour chip
		-- anchors to the hex box, whose position is relative to the row.
		local function controlLeft(row, field)
			local right = row:GetWidth() + x(row)
			local control = row[field]
			if field == "ChipFrame" then right = right + x(row.Hex) - row.Hex:GetWidth() end
			return right + x(control) - control:GetWidth()
		end
		local function compare(rows, childKey, peerKey, field)
			local child, peer = assert(rows[childKey]), assert(rows[peerKey])
			assert(child:IsShown() and peer:IsShown())
			assert(child.psCol == peer.psCol)
			return {
				control = controlLeft(child, field) - controlLeft(peer, field),
				label = x(child) + x(child.Label) - x(peer) - x(peer.Label),
			}
		end
		local function geometry()
			local byKey = {}
			for control, row in pairs(O.view.cache) do byKey[control.key or control.label] = row end
			local leftRule, rightRule = unpack(O.view.psKidRules)
			local switch, dropdown = byKey["ui.growUp"], byKey["nav.lineStyle"]
			return {
				toggle = compare(byKey, "ui.growUp", "ui.compact", "Track"),
				dropdown = compare(byKey, "nav.lineStyle", "nav.distanceUnit", "Button"),
				color = compare(byKey, "guideWindow.progressColor", "guideWindow.targetBarColor", "ChipFrame"),
				button = compare(byKey, "Child action", "Peer action", "Button"),
				rules = { shown = leftRule:IsShown() and rightRule:IsShown(),
					left = x(switch) - x(leftRule), right = x(dropdown) - x(rightRule) },
			}
		end
		local forever = geometry()
		Polestar.Set("ui.skin", "blizzard")
		local blizzard = geometry()
		Polestar.Set("ui.skin", "forever")
		emit({ forever = forever, blizzard = blizzard, restored = geometry() })`, `
		UIParent:SetSize(1920, 1080)
		PolestarDB.optionsLayout = "grouped"
		Polestar.Set("ui.skin", "forever")
		Polestar.Set("ui.optionsSize", { 1460, 800 })
		Polestar.Set("ui.locked", true)
	`);
	for (const kind of ['toggle', 'dropdown', 'color', 'button']) {
		assert.deepEqual(out.forever[kind], { control: 0, label: 24 }, `Forever ${kind}`);
		assert.deepEqual(out.blizzard[kind], { control: 24, label: 24 }, `Blizzard ${kind}`);
	}
	assert.deepEqual(out.forever.rules, { shown: true, left: 10, right: 10 });
	assert.deepEqual(out.restored, out.forever, 'switching back restores Forever geometry');
});

test('a long label wraps onto a second line before it is cut', () => {
	const out = onPage(`{
		{ kind = "toggle", key = "ui.compact", label = "${LONG}" },
		{ kind = "toggle", key = "ui.locked", label = "${LONG} and then much further on, past what two lines can hold" },
	}`, `local a, b = rows["ui.compact"], rows["ui.locked"]
		emit({ wrap = a.Label:GetWordWrap(), lines = a.Label:GetMaxLines(), twoLines = a.Label:GetNumLines(),
			cut = a.Label:IsTruncated(), longerCut = b.Label:IsTruncated(), longerLines = b.Label:GetNumLines() })`);
	assert.equal(out.wrap, true, 'the label wraps');
	assert.equal(out.lines, 2, 'at most two lines');
	assert.equal(out.twoLines, 2, 'the long label takes its second line');
	assert.equal(out.cut, false, 'a label that fits on two lines is not cut');
	assert.equal(out.longerLines, 2, 'a label longer still stops at two lines');
	assert.equal(out.longerCut, true, 'and only then is it cut');
});

test('a label on two lines makes its row taller, and the half beside it as tall', () => {
	const out = onPage(`{
		{ kind = "toggle", key = "ui.compact", label = "${LONG}" },
		{ kind = "toggle", key = "ui.locked", label = "Short" },
		{ kind = "toggle", key = "ui.growUp", label = "Short too" },
	}`, `local a, b, c = rows["ui.compact"], rows["ui.locked"], rows["ui.growUp"]
		local _, ay = a:GetPoint(1)
		emit({ a = a:GetHeight(), b = b:GetHeight(), c = c:GetHeight(), lines = a.Label:GetNumLines(),
			labelH = a.Label:GetStringHeight(), base = Polestar.Widgets.COMPACT_H })`,
	// The largest text size: two lines of label no longer fit in the 36px row.
	'Polestar.Set("ui.textSize", 1.4)');
	assert.equal(out.lines, 2);
	assert.ok(out.a > out.base, `the row grows past ${out.base} to hold two lines (${out.a})`);
	assert.ok(out.a >= out.labelH, 'the row holds the whole label');
	assert.equal(out.b, out.a, 'the half beside it is as tall, so the hairlines meet');
	assert.equal(out.c, out.base, 'the next row keeps the standard height');
});

test('Move is a glyph in the extras column, and the label sits beside its control', () => {
	const out = runAddon({
		stubs: ['stub_ui.lua'],
		addons: [{ name: 'Polestar', files: ALL }],
		script: `Polestar.UI.LoadOptions()
			uistub.install()
			stub.login()
			Polestar.UI.ShowOptions("guide")
			Polestar.UI.Options.Select("guide", "Arrow & routes")
			local rows = Polestar.UI.Options.Controls("guide", "Arrow & routes")
			local w = rows["nav.arrow"]
			local m = w.MoveButton
			local inExtras = false
			for _, e in ipairs(w.psExtras or {}) do if e == m then inExtras = true end end
			local function at() local p, _, _, x = w.Track:GetPoint(1); return p, x end
			local tp, tx = at()
			local mp, _, _, mx = m:GetPoint(1)
			local wide = { width = w:GetWidth(), track = { tp, tx }, move = { mp, mx }, label = w.Label:GetWidth(), switchW = w.Track:GetWidth() }
			-- A half too narrow for the label column: the control back on the right edge.
			Polestar.Widgets.LayoutRow(w, 300)
			local np, nx = at()
			emit({ glyph = m.psMove == true, text = rawget(m, "Text") ~= nil, icon = tostring(m.Icon:GetTexture()), inExtras = inExtras,
				wide = wide, narrow = { np, nx } })`,
	}).emitted[0];
	assert.equal(out.glyph, true, 'Move is the extras column\'s glyph');
	assert.equal(out.text, false, 'it has no text label');
	assert.match(out.icon, /move$/, 'it draws the move glyph');
	assert.equal(out.inExtras, true, 'it stands with the row\'s extras');
	const { width, track, move, label, switchW } = out.wide;
	assert.equal(label, 196, 'the label takes its 196px column');
	assert.equal(track[0], 'RIGHT');
	const controlLeft = width + track[1] - switchW;
	assert.equal(controlLeft, 16 + 196 + 10, 'the switch stands 10px after the label column');
	assert.equal(move[0], 'LEFT');
	assert.ok(move[1] > controlLeft + 168, `Move stands right of the control zone (${move[1]})`);
	assert.ok(move[1] + 20 <= width - 16, 'and inside the half');
	assert.deepEqual(out.narrow, ['RIGHT', -16], 'a narrow half keeps its control on the right edge');
});

test('sidebar icons are unique: no two pages of the settings window share a glyph', () => {
	const out = runAddon({
		stubs: ['stub_ui.lua'],
		addons: [{ name: 'Polestar', files: ALL }],
		script: `Polestar.UI.LoadOptions()
			uistub.install()
			stub.login()
			Polestar.UI.ShowOptions()
			local icons = {}
			for _, b in ipairs(PolestarOptions.navButtons) do
				local item = b.psItem
				if b:IsShown() and item and not item.group and not item.heading then
					icons[#icons + 1] = { key = item.key, icon = item.icon or "compact" }
				end
			end
			emit({ icons = icons })`,
	}).emitted[0].icons;
	assert.ok(out.length >= 8, `the sidebar lists its pages (${out.length})`);
	const seen = {};
	for (const { key, icon } of out) (seen[icon] = seen[icon] || []).push(key);
	const doubled = Object.entries(seen).filter(([, keys]) => keys.length > 1).map(([icon, keys]) => `${icon}: ${keys.join(', ')}`);
	assert.deepEqual(doubled, [], 'each page has a glyph of its own');
});

test('a card title is the heading 1px larger, and the window has no first-open hint line', () => {
	const out = onPage(`{ { kind = "toggle", key = "ui.compact", label = "One" }, { kind = "toggle", key = "ui.locked", label = "Two" } }`,
		`local _, heading = Polestar.Theme.FontSpec("heading")
		local _, card = Polestar.Theme.FontSpec("cardTitle")
		emit({ heading = heading, card = card, intro = rawget(O.view, "Intro") ~= nil })`);
	assert.equal(out.card, out.heading + 1, 'the card title is one pixel above the heading');
	assert.equal(out.intro, false, 'no hint bar over the first card');
});

test('a card title takes the skin\'s cardTitle colour: brightened text by default, Hearth\'s gold title', () => {
	const out = runAddon({
		stubs: ['stub_ui.lua'],
		addons: [{ name: 'Polestar', files: ALL }],
		script: `Polestar.UI.LoadOptions()
			uistub.install()
			stub.login()
			assert(Polestar.RegisterOptions({ page = "Rows", key = "rows", tab = "Tab", section = "Section", controls = { { kind = "toggle", key = "ui.compact", label = "One" } } }))
			Polestar.UI.ShowOptions("rows")
			local r, g, b = Polestar.UI.Options.view.cards[1].Title:GetTextColor()
			local pal, skins = Polestar.Theme.Palette(), Polestar.Theme.SKIN_PALETTES
			local own = {}
			for _, id in ipairs({ "halo", "hearth", "forever", "blizzard", "classic" }) do own[id] = { skins[id].cardTitle, skins[id].title } end
			emit({ drawn = { r, g, b }, house = pal.cardTitle, own = own })`,
	}).emitted[0];
	const near = (a, b) => a.slice(0, 3).every((v, i) => Math.abs(v - b[i]) < 0.01);
	assert.ok(near(out.drawn, [1, 1, 1]), `the house look draws the title at the text's light end (${out.drawn})`);
	assert.ok(near(out.house, [1, 1, 1]), 'and its palette has cardTitle there');
	for (const id of ['hearth', 'forever', 'blizzard', 'classic']) {
		assert.ok(near(out.own[id][0], out.own[id][1]), `${id}: cardTitle is its gold title, not forced white`);
	}
	assert.ok(near(out.own.halo[0], [1, 1, 1]), 'Halo: its title is its text, so the bright end');
});
