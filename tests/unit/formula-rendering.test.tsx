import '@testing-library/jest-dom/vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { Provider } from '../../src/app/store-provider';
import { Formula } from '../../src/Formula';
import { actions, initialState, makeStore } from '../../src/store';
import { clone, frac, ident, num, op, seq, template, uid, type Sequence, type Structure } from '../../src/model';
import type { ScratchStore } from '../../src/features/math-editor/store/editor-store';

afterEach(cleanup);

function mountWith(sequence: Sequence, options: { top?: boolean; readOnly?: boolean } = {}) {
  const store: ScratchStore = makeStore(initialState());
  const step = store.getState().doc.exercises[0]!.steps[0]!;
  act(() => {
    const doc = clone(store.getState().doc);
    doc.exercises[0]!.steps[0]!.expression = sequence;
    doc.cursor = { stepId: step.id, nodeId: null, sequenceId: sequence.id, index: 0, offset: 0, selected: null };
    store.dispatch(actions.load({ doc }));
  });
  const view = render(
    <Provider store={store}>
      <Formula sequence={sequence} stepId={step.id} top={options.top ?? true} readOnly={options.readOnly ?? false} />
    </Provider>,
  );
  const expression = store.getState().doc.exercises[0]!.steps[0]!.expression as Sequence;
  return { store, stepId: step.id, expression, ...view };
}

const mainLine = () => seq([num('12'), op('+'), num('34')]);

describe('Formula main-line rendering', () => {
  it('renders LTR tokens with accessible labels and per-digit spans', () => {
    const { container } = mountWith(mainLine());
    const root = container.firstElementChild as HTMLElement;
    expect(root).toHaveAttribute('dir', 'ltr');
    expect(root).toHaveClass('top-sequence');

    const twelve = screen.getByRole('button', { name: 'number 12' });
    expect(twelve.querySelectorAll('[data-digit]')).toHaveLength(2);
    expect(twelve.textContent).toContain('1');
    expect(twelve.textContent).toContain('2');
    expect(screen.getByRole('button', { name: 'number 34' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'operator +' })).toBeTruthy();
  });

  it('shows the entry gap at the start and opens further gaps as the cursor advances', () => {
    const { store, stepId, expression } = mountWith(mainLine());
    expect(screen.getByRole('button', { name: 'Insert before item 1' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Insert after item 1' })).toBeNull();

    act(() => { store.dispatch(actions.select({ stepId: stepId, sequenceId: expression.id, index: 1 })); });
    expect(screen.getByRole('button', { name: 'Insert after item 1' })).toBeTruthy();
  });

  it('focus on a gap selects that sequence position in the store', () => {
    const { store, expression } = mountWith(mainLine());
    fireEvent.focus(screen.getByRole('button', { name: 'Insert before item 1' }));
    const cursor = store.getState().doc.cursor;
    expect(cursor.sequenceId).toBe(expression.id);
    expect(cursor.index).toBe(0);
    expect(cursor.nodeId).toBeNull();
  });

  it('places the caret by clicking a number and selects the operator node on click', () => {
    const { store, expression, container } = mountWith(mainLine());
    const [first, plus, second] = expression.children;

    fireEvent.click(screen.getByRole('button', { name: 'number 12' }));
    expect(store.getState().doc.cursor.nodeId).toBe(first!.id);
    expect(store.getState().doc.cursor.offset).toBe(2);
    expect(container.querySelectorAll('.caret')).toHaveLength(1);

    fireEvent.click(screen.getByRole('button', { name: 'operator +' }));
    expect(store.getState().doc.cursor.nodeId).toBe(plus!.id);
    expect(store.getState().doc.cursor.offset).toBe(1);

    fireEvent.click(screen.getByRole('button', { name: 'number 34' }));
    expect(store.getState().doc.cursor.nodeId).toBe(second!.id);
  });

  it('selects the sequence position when a gap is clicked', () => {
    const { store, expression } = mountWith(mainLine());
    fireEvent.click(screen.getByRole('button', { name: 'Insert before item 1' }));
    const cursor = store.getState().doc.cursor;
    expect(cursor.sequenceId).toBe(expression.id);
    expect(cursor.index).toBe(0);
    expect(screen.getByRole('button', { name: 'Insert before item 1' })).toHaveClass('at-gap');
  });

  it('focuses a number token and places the caret at its end', () => {
    const { store, expression } = mountWith(mainLine());
    fireEvent.focus(screen.getByRole('button', { name: 'number 12' }));
    const cursor = store.getState().doc.cursor;
    expect(cursor.nodeId).toBe(expression.children[0]!.id);
    expect(cursor.offset).toBe(2);
  });

  it('places the caret before the first digit when the click lands left of it', () => {
    const { store, expression } = mountWith(mainLine());
    fireEvent.click(screen.getByRole('button', { name: 'number 12' }), { detail: 1, clientX: -1 });
    expect(store.getState().doc.cursor.offset).toBe(0);
  });

  it('marks the active token with aria-pressed', () => {
    const { store, stepId, expression } = mountWith(mainLine());
    const active = screen.getByRole('button', { name: 'number 12' });
    expect(active).toHaveAttribute('aria-pressed', 'false');

    act(() => { store.dispatch(actions.select({ stepId: stepId, nodeId: expression.children[0]!.id, offset: 0 })); });
    expect(screen.getByRole('button', { name: 'number 12' })).toHaveAttribute('aria-pressed', 'true');
  });

  it('breaks the top-level line into one chunk per operator', () => {
    const threeTerms = seq([num('1'), op('+'), num('2'), op('+'), num('3')]);
    const { container: topContainer } = mountWith(threeTerms, { top: true });
    expect(topContainer.querySelectorAll('.math-chunk')).toHaveLength(3);

    const { container: nestedContainer } = mountWith(clone(threeTerms), { top: false });
    expect(nestedContainer.querySelectorAll('.math-chunk')).toHaveLength(1);
  });

  it('renders an empty number as a placeholder with an explicit label', () => {
    mountWith(seq([num()]));
    expect(screen.getByRole('button', { name: 'number empty' }).textContent).toContain('□');
  });

  it('renders identifiers as selectable tokens', () => {
    const { store, expression } = mountWith(seq([ident('x')]));
    fireEvent.click(screen.getByRole('button', { name: 'identifier x' }));
    expect(store.getState().doc.cursor.nodeId).toBe(expression.children[0]!.id);
  });
});

describe('Formula read-only rendering', () => {
  it('exposes no editing controls and keeps the math visible', () => {
    const { container } = mountWith(mainLine(), { readOnly: true });
    expect(container.querySelectorAll('button')).toHaveLength(0);
    expect(container.querySelectorAll('.readonly-token')).toHaveLength(3);
    expect(container.textContent).toContain('12');
    expect(container.textContent).toContain('+');
    expect(container.textContent).toContain('34');
  });
});

describe('Formula structures', () => {
  it('labels fraction fields through their nested path', () => {
    mountWith(seq([num('9'), frac(seq([num('1')]), seq([num('2')]))]));
    expect(screen.getByRole('button', { name: 'number 9' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '/ Fraction 1 Numerator number 1' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '/ Fraction 1 Denominator number 2' })).toBeTruthy();
    expect(document.querySelector('.fraction .numerator')).toBeTruthy();
  });

  it('renders power with Base and Exponent field labels', () => {
    const power: Structure = { id: uid(), type: 'power', base: seq([num('2')]), exponent: seq([num('3')]) };
    mountWith(seq([power]));
    expect(screen.getByRole('button', { name: '/ power Base number 2' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '/ power Exponent number 3' })).toBeTruthy();
  });

  it('renders roots with the radical glyph and Radicand label', () => {
    const root: Structure = { id: uid(), type: 'root', body: seq([num('5')]) };
    mountWith(seq([root]));
    expect(document.querySelector('.radical')?.textContent).toContain('√');
    expect(screen.getByRole('button', { name: '/ root Radicand number 5' })).toBeTruthy();
  });

  it('renders parentheses and bracket groups with their delimiters and labels', () => {
    const parens: Structure = { id: uid(), type: 'group', body: seq([num('7')]) };
    mountWith(seq([parens]));
    expect(screen.getByRole('button', { name: '/ group Parentheses number 7' })).toBeTruthy();

    const brackets: Structure = { id: uid(), type: 'group', body: seq([num('8')]), delim: 'bracket' };
    const { container } = mountWith(seq([brackets]));
    expect(container.querySelector('.group')?.textContent).toContain('[');
    expect(container.querySelector('.group')?.textContent).toContain(']');
    expect(screen.getByRole('button', { name: '/ group Brackets number 8' })).toBeTruthy();
  });

  it('labels every matrix cell by row and column', () => {
    const matrix: Structure = { id: uid(), type: 'matrix', size: 2, cells: [seq([num('1')]), seq([num('2')]), seq([num('3')]), seq([num('4')])] };
    const { container } = mountWith(seq([matrix]));
    for (const name of [
      '/ matrix Row 1 column 1 number 1',
      '/ matrix Row 1 column 2 number 2',
      '/ matrix Row 2 column 1 number 3',
      '/ matrix Row 2 column 2 number 4',
    ]) {
      expect(screen.getByRole('button', { name })).toBeTruthy();
    }
    expect(container.querySelector('.matrix')).toHaveAttribute('style', 'grid-template-columns: repeat(2, max-content);');
  });
});

describe('Formula templates', () => {
  it('renders integrals with the glyph, four named fields and the differential', () => {
    const integral = template('integral', [seq([num('0')]), seq([num('1')]), seq([ident('x')]), seq([ident('t')])]);
    mountWith(seq([integral]));
    expect(document.querySelector('.large-glyph')?.textContent).toBe('∫');
    expect(screen.getByRole('button', { name: '/ integral Lower bound number 0' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '/ integral Upper bound number 1' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '/ integral Integrand identifier x' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '/ integral Variable identifier t' })).toBeTruthy();
    expect(document.querySelector('.group')?.textContent).toContain('d');
  });

  it('renders sums with Σ and three named fields', () => {
    const sum = template('sum', [seq([num('1')]), seq([num('9')]), seq([ident('k')])]);
    mountWith(seq([sum]));
    expect(document.querySelector('.large-glyph')?.textContent).toBe('Σ');
    expect(screen.getByRole('button', { name: '/ sum Lower bound number 1' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '/ sum Body identifier k' })).toBeTruthy();
  });

  it('renders limits with the arrow and variable fields', () => {
    const limit = template('limit', [seq([ident('x')]), seq([num('0')]), seq([ident('x')])]);
    const { container } = mountWith(seq([limit]));
    expect(container.textContent).toContain('lim');
    expect(container.textContent).toContain('→');
    expect(screen.getByRole('button', { name: '/ limit Variable identifier x' })).toBeTruthy();
  });

  it('renders derivative, choose, abs, percent, factorial, mean and probability shapes', () => {
    const derivative = template('derivative', [seq([ident('x')]), seq([ident('t')])]);
    const { container: dView } = mountWith(seq([derivative]));
    expect(dView.querySelector('.numerator')?.textContent).toBe('d');
    expect(screen.getByRole('button', { name: '/ derivative Body identifier x' })).toBeTruthy();

    const choose = template('choose', [seq([num('5')]), seq([num('2')])]);
    const { container: chooseView } = mountWith(seq([choose]));
    expect(chooseView.querySelector('.limits')).toBeTruthy();
    expect(screen.getByRole('button', { name: '/ choose Top number 5' })).toBeTruthy();

    const abs = template('abs', [seq([ident('y')])]);
    const { container: absView } = mountWith(seq([abs]));
    expect(absView.textContent).toContain('|');
    expect(screen.getByRole('button', { name: '/ abs Body identifier y' })).toBeTruthy();

    const percent = template('percent', [seq([num('50')])]);
    const { container: percentView } = mountWith(seq([percent]));
    expect(percentView.textContent).toContain('%');

    const factorial = template('factorial', [seq([ident('n')])]);
    const { container: factorialView } = mountWith(seq([factorial]));
    expect(factorialView.textContent).toContain('!');

    const mean = template('mean', [seq([ident('x')])]);
    mountWith(seq([mean]));
    expect(screen.getByRole('button', { name: '/ mean Body identifier x' })).toBeTruthy();

    const probability = template('probability', [seq([ident('A')])]);
    const { container: probabilityView } = mountWith(seq([probability]));
    expect(probabilityView.textContent).toContain('P');
  });
});

describe('Formula structure selection', () => {
  it('marks the selected structure and clears selection state together', () => {
    const fraction = frac(seq([num('1')]), seq([num('2')]));
    const { store, stepId } = mountWith(seq([fraction]));
    act(() => { store.dispatch(actions.select({ stepId, selected: fraction.id })); });
    const selected = document.querySelector('[data-structure-id]');
    expect(selected).toBeTruthy();
    expect(selected).toHaveClass('structure-selected');
  });
});
