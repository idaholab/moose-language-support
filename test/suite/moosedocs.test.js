// Renders MooseDocs pages through the Markdown preview plugin and checks the output.
//
// Run with `npm run test-moosedocs`. The tests read MOOSE from $MOOSE_DIR, or else from a
// `moose` directory next to this repository, and they are skipped if neither exists.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const MarkdownIt = require('markdown-it');
const { mooseDocsPlugin } = require('../../out/moosedocs/plugin');

const mooseDir = process.env.MOOSE_DIR || path.resolve(__dirname, '..', '..', '..', 'moose');
const page = path.join(mooseDir, 'framework/doc/content/source/timeintegrators/ExplicitSSPRungeKutta.md');
const md = new MarkdownIt({ html: true }).use(mooseDocsPlugin);
const count = (s, re) => (s.match(re) || []).length;

// Wrap the image and link rules as VS Code does after it loads plugins (see markdownEngine.ts
// in markdown-language-features). The image rule edits cached tokens, and the link rule
// records the href before it calls the plugin rules.
for (const [rule, edit] of [
	['image', (t) => !t.attrGet('data-src') && (t.attrSet('data-src', t.attrGet('src')), t.attrSet('src', 'webview:' + t.attrGet('src')))],
	['link_open', (t) => t.attrSet('data-href', t.attrGet('href'))],
]) {
	const original = md.renderer.rules[rule];
	md.renderer.rules[rule] = (tokens, idx, options, env, self) => {
		edit(tokens[idx]);
		return original ? original(tokens, idx, options, env, self) : self.renderToken(tokens, idx, options);
	};
}

// Parse without the document and render with it, as VS Code does. Render twice, because
// VS Code caches the tokens and renders them again.
function render(src, file = page) {
	const tokens = md.parse(src, {});
	const env = () => ({ currentDocument: { fsPath: file } });
	const html = md.renderer.render(tokens, md.options, env());
	assert.strictEqual(md.renderer.render(tokens, md.options, env()), html, 'a second render is the same');
	return html;
}

suite('MooseDocs preview', function () {
	suiteSetup(function () {
		if (!fs.existsSync(page))
			this.skip();
	});

	test('equations render with KaTeX and every [eq:...] resolves', () => {
		const src = fs.readFileSync(page, 'utf8');
		const html = render(src);
		const equations = count(src, /^\\begin\{equation\*?\}/gm);
		const blocks = html.split('<div class="moosedocs-equation"').slice(1);
		assert.ok(equations > 0);
		assert.strictEqual(blocks.length, equations, 'every \\begin{equation} renders as an equation');
		for (const block of blocks)
			assert.ok(block.includes('class="katex-display"'), 'KaTeX display math');
		assert.ok(!html.includes('katex-error'), 'no KaTeX error spans');
		assert.ok(!html.includes('\\begin{equation'), 'no raw equation source');

		const refs = [...src.matchAll(/\[(eq:[^\]\s]+)\]/g)].map((m) => m[1]);
		assert.ok(refs.length > 0);
		for (const ref of refs) {
			assert.ok(html.includes(`<div class="moosedocs-equation" id="${ref}">`), `label ${ref}`);
			assert.ok(new RegExp(`<a href="#${ref}" class="moosedocs-ref" data-href="#${ref}">Eq\\. \\(\\d+\\)</a>`).test(html),
				`reference ${ref}`);
		}
		assert.ok(!/\[eq:/.test(html), 'no unresolved [eq:...] references');
	});

	test('media, links, citations, and placeholders', () => {
		const html = render(fs.readFileSync(page, 'utf8'));
		assert.strictEqual(count(html, /<figure class="moosedocs-float moosedocs-media"/g), 2);
		assert.ok(html.includes('<img src="webview:../../media/time_integrators/ssprk_convergence_with_bc.png"'));
		assert.ok(html.includes('<span class="moosedocs-caption-prefix">Figure 2: </span>'));
		assert.ok(html.includes('<a href="#ssprk_convergence_no_bc" class="moosedocs-ref" data-href="#ssprk_convergence_no_bc">Figure 2</a>'));
		assert.ok(html.includes('<a href="ExplicitTimeIntegrator.md" data-href="ExplicitTimeIntegrator.md">ExplicitTimeIntegrator</a>'),
			'[/Page.md]');
		assert.ok(html.includes('<a href="../bcs/FunctionDirichletBC.md" data-href="../bcs/FunctionDirichletBC.md">FunctionDirichletBC</a>'),
			'[Text](Page.md)');
		assert.ok(html.includes('<span class="moosedocs-cite">[gottlieb2005]</span>'));
		assert.ok(html.includes('<div class="moosedocs-placeholder">!bibtex bibliography</div>'));
	});

	test('alerts, listings, inline commands, and unknown commands', () => {
		const html = render([
			'!alert warning title=Be $\\alpha$ careful',
			'Alert *text*.',
			'',
			'!alert! tip',
			'First paragraph.',
			'',
			'Second paragraph.',
			'!alert-end!',
			'',
			'!listing framework/doc/content/source/timeintegrators/ExplicitSSPRungeKutta.md',
			'         start=## Implementation end=###',
			'         id=lst caption=A listing',
			'',
			'!listing ExplicitSSPRungeKutta.md line=Here the time residual',
			'',
			'!listing ExplicitSSPRungeKutta.md re=(?P<content>!syntax parameters.*?)$',
			'',
			'[lst] uses [!param](/Executioner/TimeIntegrator/dt) and [!ac](FEM). $$x^2$$',
			'',
			'!equation id=eq:energy',
			'E = m c^2',
			'',
			'See [eq:energy].',
			'',
			'!unknown thing a=b',
			'',
			'[](ExplicitSSPRungeKutta.md)',
		].join('\n'));
		assert.ok(html.includes('moosedocs-alert moosedocs-alert-warning'));
		assert.ok(/WARNING: Be <span class="katex">/.test(html), 'alert title with math');
		assert.ok(html.includes('<p>Alert <em>text</em>.</p>'));
		assert.ok(html.includes('<p>Second paragraph.</p>'), '!alert! block content');
		assert.ok(html.includes('Listing 1: </span>A listing'));
		assert.ok(/<code class="language-markdown">## Implementation\n\n\[eq:ssprk_stage_update\]/.test(html),
			'listing start and end');
		assert.ok(html.includes('<code class="language-markdown">Here the time residual is added'), 'listing line');
		assert.ok(html.includes('>!syntax parameters /Executioner/TimeIntegrator/ExplicitSSPRungeKutta\n<'),
			'listing re');
		assert.ok(html.includes('<a href="#lst" class="moosedocs-ref" data-href="#lst">Listing 1</a>'));
		assert.ok(html.includes('<span class="moosedocs-param" title="/Executioner/TimeIntegrator/dt">dt</span>'));
		assert.ok(html.includes('<span class="moosedocs-ac">FEM</span>'));
		assert.ok(html.includes('class="katex-display"'), '$$...$$ is display math');
		assert.ok(html.includes('<div class="moosedocs-equation" id="eq:energy">'));
		assert.ok(html.includes('<a href="#eq:energy" class="moosedocs-ref" data-href="#eq:energy">Eq. (1)</a>'));
		assert.ok(html.includes('<div class="moosedocs-placeholder">!unknown thing a=b</div>'));
		assert.ok(html.includes('<a href="ExplicitSSPRungeKutta.md" data-href="ExplicitSSPRungeKutta.md">ExplicitSSPRungeKutta</a>'),
			'empty link');
	});

	test('table captions and references', () => {
		const html = render([
			'!table id=tab:demo caption=A *demo* table',
			'| a | b |',
			'| - | - |',
			'| 1 | 2 |',
			'',
			'!table caption=Unnumbered',
			'| c |',
			'| - |',
			'',
			'See [tab:demo].',
		].join('\n'));
		assert.ok(html.includes('<figure class="moosedocs-float moosedocs-table" id="tab:demo">\n<figcaption>\n'
			+ '<span class="moosedocs-caption-prefix">Table 1: </span>A <em>demo</em> table</figcaption>\n<table>'));
		assert.ok(html.includes('<figcaption>Unnumbered</figcaption>\n<table>'), 'caption without an id');
		assert.ok(html.includes('<a href="#tab:demo" class="moosedocs-ref" data-href="#tab:demo">Table 1</a>'));
	});

	test('listing block= and remove= on input files', () => {
		const input = 'test/tests/kernels/simple_diffusion/simple_diffusion.i';
		const listing = (settings) => {
			const html = render(`!listing ${input} ${settings}`);
			const code = /<code class="language-ini">([\s\S]*?)<\/code>/.exec(html);
			assert.ok(code, `listing with ${settings}: ${html}`);
			return code[1];
		};
		assert.strictEqual(listing('block=Kernels'),
			'[Kernels]\n  [diff]\n    type = Diffusion\n    variable = u\n  []\n[]\n');
		assert.strictEqual(listing('block=BCs/right'),
			'[BCs/right]\n  type = DirichletBC\n  variable = u\n  boundary = right\n  value = 1\n[]\n');
		assert.strictEqual(listing('block=Variables Outputs'),
			'[Variables]\n  [u]\n  []\n[]\n\n[Outputs]\n  exodus = true\n[]\n');
		assert.strictEqual(listing('block=BCs remove=BCs/left BCs/right/value'),
			'[BCs]\n  [right]\n    type = DirichletBC\n    variable = u\n    boundary = right\n  []\n[]\n');
		assert.ok(render(`!listing ${input} block=Nope`).includes('(block not found: Nope)'));

		// A header such as [a/b] opens the blocks a and b.
		const html = render('!listing test/tests/postprocessors/num_time_steps/numtimesteps.i block=Postprocessors');
		assert.ok(html.includes('>[Postprocessors/timestep_ctr]\n  type = NumTimeSteps\n[]\n<'));

		// Blocks can come from an included file.
		assert.ok(render('!listing test/tests/kernels/conservative_advection/full_upwinding_1D.i block=BCs')
			.includes('>[BCs]\n  [u_injection_left]\n    type = InflowBC\n'));
	});
});
