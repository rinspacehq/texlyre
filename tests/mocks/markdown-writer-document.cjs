// The CJS host suites already replace Milkdown's ESM browser runtime.
// Real document transactions are checked in the module and browser acceptance.
const React = require('react');

module.exports = {
	createHeadingInputRule: () => () => async () => () => {},
	DocumentEditor: React.forwardRef(function DocumentEditor(props, ref) {
		React.useImperativeHandle(ref, () => ({
			flush: () => props.markdown,
			getMarkdown: () => props.markdown,
			insertDisplayMath() {},
		}));
		return React.createElement('div', {
			'data-testid': 'document-editor-boundary',
			'aria-readonly': Boolean(props.readOnly),
		}, props.markdown);
	}),
};
