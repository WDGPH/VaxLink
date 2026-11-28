// A local chart with the grid, native selects and partial form replacements used
// by Multiple Immunizations. The browser delivers real change and history events.
const form = 'recordImmsForm';
const section = form + ':immsDetails_dataTable';
const fields = section + ':immsDetails_Factory:';
const grid = fields + 'historicalfactoryTable:';
export const lotField =
  fields + 'immsDetailssection_LotInfo:lotNumberSelect:selectOneMenu';
export const agents = ['Sample Alpha', 'Sample Bravo', 'Sample Charlie'];
export const lots = ['SIMAA', 'SIMBB', 'SIMCC'];

function menu(id, options, selected = '') {
  const choices = options.map(
    (text, i) =>
      `<option value="v${i}" ${text === selected ? 'selected' : ''}>${text}</option>`
  );
  return `<div class="ui-selectonemenu" id="${id}"><select id="${id}_input">
    <option value="">Select</option>${choices.join('')}</select>
    <label id="${id}_label">${selected || 'Select'}</label></div>`;
}

function button(id, text) {
  return `<button type="button" data-action="${text}" id="${fields}${id}">${text}</button>`;
}

function gridForm() {
  const rows = Array.from({ length: 10 }, (_, i) => {
    const id = grid + 'dataTable:' + i;
    return `<tr data-ri="${i}" data-rk="entry-${i}"><td>${menu(id + ':immsAgentMenu:selectOneMenu', agents)}</td>
      <td><input id="${id}:dateIn1:dateInput_input"></td></tr>`;
  });
  return `<section id="${section}"><table><tbody id="${grid}dataTable_data">${rows.join('')}</tbody></table>
    <button type="button" id="${grid}addButtonId:commandButtonId">Add</button>
    ${button('Bottom_btnNextPage', 'Enter Details')}</section>`;
}

export function detailForm(action, date, reordered) {
  const row = ['Enter Details', 'Next', 'Delete'].indexOf(action);
  const gridRow = reordered ? [1, 0, 2][row] : row;
  const offered = row === 1 ? 'OTHER' : lots[gridRow];
  return `<section id="${section}"><span class="pageCounterSpan">${row ? 2 : 1} of ${row === 2 ? 2 : 3} Immunizations</span>
    ${menu(fields + 'immsDetailssection_recordImms_agentiterm:selectOneMenu', [agents[gridRow]], agents[gridRow])}
    <input id="${fields}immsDetailssection_dateAdministedDate:dateInput_input" value="${date}">
    <input id="${fields}immsDetailssection_dateAdministedDate:timeInput:timeInput" value="09:30">
    ${menu(lotField, [offered], row === 1 ? offered : '')}
    ${button('Bottom_btnApplyAddNext', 'Next')}${button('Bottom_btnRemoveNext', 'Delete')}</section>`;
}

function operateChart(sectionId, lotId) {
  let date;
  document.addEventListener('change', ({ target }) => {
    if (target.tagName === 'SELECT') {
      document.getElementById(
        target.id.replace(/_input$/, '_label')
      ).textContent = target.selectedOptions[0].text;
    }
  });
  document.addEventListener('click', async ({ target }) => {
    const action = target.closest('[data-action]')?.dataset.action;
    if (!action) return;
    if (action === 'Enter Details')
      date = document.querySelector('input[id*="dateIn1"]').value;
    const response = await fetch('details', {
      method: 'POST',
      body: JSON.stringify({ action, date })
    });
    const markup = await response.text();
    if (action === 'Next') {
      // Panorama can update its counter before replacing the outgoing Lot.
      document.querySelector('.pageCounterSpan').textContent =
        '2 of 3 Immunizations';
      location.hash = 'topPageAnchor';
      await new Promise((resolve) => {
        window.installNextDetail = resolve;
      });
      const oldLot = document.getElementById(lotId + '_input');
      window.outgoingLot = oldLot.selectedOptions[0].text;
    }
    const section = document.getElementById(sectionId);
    if (action !== 'Delete') {
      section.outerHTML = markup;
      return;
    }

    // Expose the incoming step, Agent, date and Lot options while keeping
    // the outgoing native select. The final update changes only that node.
    const template = document.createElement('template');
    template.innerHTML = markup;
    const selectId = lotId + '_input';
    const replacement = template.content.getElementById(selectId);
    const select = document.getElementById(selectId);
    select.innerHTML = replacement.innerHTML;
    select.value = replacement.value;
    replacement.replaceWith(select);
    section.replaceWith(template.content);
    await new Promise((resolve) => {
      window.installDetailLot = resolve;
    });
    const refreshed = select.cloneNode(true);
    refreshed.value = select.value;
    select.replaceWith(refreshed);
  });
}

export function chartPage() {
  return `<!doctype html><div id="topPageAnchor"></div><form id="${form}">${gridForm()}</form>
    <script>(${operateChart})(${JSON.stringify(section)},${JSON.stringify(lotField)})</script>`;
}
