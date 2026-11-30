// A local chart with the grid, native selects and partial form replacements used
// by Multiple Immunizations. The browser delivers real change and history events.
const form = 'recordImmsForm';
const section = form + ':immsDetails_dataTable';
const fields = section + ':immsDetails_Factory:';
const grid = fields + 'historicalfactoryTable:';
const detailAgent =
  fields + 'immsDetailssection_recordImms_agentiterm:selectOneMenu';
export const lotField =
  fields + 'immsDetailssection_LotInfo:lotNumberSelect:selectOneMenu';
export const agents = ['Sample Alpha', 'Sample Bravo', 'Sample Charlie'];
export const lots = ['SIMAA', 'SIMBB', 'SIMCC'];

export function lotText(lot) {
  return `${lot} - Exp. 2099 Dec 31`;
}

function menu(id, options, selected = '', placeholder = 'Select') {
  const choices = options.map(
    (text, i) =>
      `<option value="v${i}" ${text === selected ? 'selected' : ''}>${text}</option>`
  );
  return `<div class="ui-selectonemenu" id="${id}">
    <div class="ui-helper-hidden-accessible"><select id="${id}_input" tabindex="-1">
      <option value="">${placeholder}</option>${choices.join('')}</select></div>
    <label id="${id}_label">${selected || placeholder}</label></div>`;
}

function button(id, text) {
  return `<button type="submit" data-action="${text}" id="${fields}${id}"><span>${text}</span></button>`;
}

function gridForm() {
  const rows = Array.from({ length: 10 }, (_, i) => {
    const id = grid + 'dataTable:' + i;
    return `<tr data-ri="${i}" data-rk="entry-${i}"><td>${menu(id + ':immsAgentMenu:selectOneMenu', agents)}</td>
      <td><input id="${id}:dateIn1:dateInput_input"></td></tr>`;
  });
  return `<section id="${section}"><table><tbody id="${grid}dataTable_data">${rows.join('')}</tbody></table>
    <button type="button" id="${grid}addButtonId:commandButtonId">Add</button>
    ${button('_btnNextPage', 'Enter Details')}</section>`;
}

export function detailForm(action, date, reordered) {
  const row = ['Enter Details', 'Next', 'Delete'].indexOf(action);
  const gridRow = reordered ? [1, 0, 2][row] : row;
  const offered = row === 1 ? 'OTHER' : lots[gridRow];
  const choices =
    row === 2
      ? [`${offered}0`, 'OTHER-1', 'OTHER-2', 'N-OTHER-3', offered, 'OTHER-4']
      : [offered];
  return `<section id="${section}"><span id="pageCounterSpan" class="immsCounter">${row ? 2 : 1} of ${row === 2 ? 2 : 3} Immunizations</span>
    ${menu(detailAgent, [agents[gridRow]], agents[gridRow])}
    <input id="${fields}immsDetailssection_dateAdministedDate:dateInput_input" value="${date}">
    <input id="${fields}immsDetailssection_dateAdministedDate:timeInput:timeInput" value="09:30">
    ${menu(lotField, choices.map(lotText), row === 1 ? lotText(offered) : '', '')}
    ${button('Bottom_btnApplyAddNext', 'Next')}${button('Bottom_btnRemoveNext', 'Delete')}</section>`;
}

function operateChart(sectionId, lotId, anchorAfterReplacement) {
  let date;
  document.addEventListener('change', ({ target }) => {
    if (target.tagName === 'SELECT') {
      document.getElementById(
        target.id.replace(/_input$/, '_label')
      ).textContent = target.selectedOptions[0].text;
    }
  });
  document.addEventListener('click', async (event) => {
    const action = event.target.closest('[data-action]')?.dataset.action;
    if (!action) return;
    event.preventDefault();
    if (action === 'Enter Details')
      date = document.querySelector('input[id*="dateIn1"]').value;
    const response = await fetch('details', {
      method: 'POST',
      body: JSON.stringify({ action, date })
    });
    const markup = await response.text();
    if (action === 'Next') {
      if (!anchorAfterReplacement) {
        // Also exercise a counter and fragment change on the outgoing Lot.
        document.getElementById('pageCounterSpan').textContent =
          '2 of 3 Immunizations';
        location.hash = 'topPageAnchor';
      }
      await new Promise((resolve) => {
        window.installNextDetail = resolve;
      });
      const oldLot = document.getElementById(lotId + '_input');
      window.outgoingLot = oldLot.selectedOptions[0].text;
    }
    const section = document.getElementById(sectionId);
    if (action !== 'Delete') {
      section.outerHTML = markup;
      if (action === 'Next' && anchorAfterReplacement) {
        // Training replaces the table and Lot before scrolling to the anchor.
        await new Promise((resolve) => {
          window.installNextAnchor = resolve;
        });
        location.hash = 'topPageAnchor';
      }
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

export function chartPage(anchorAfterReplacement) {
  return `<!doctype html>
    <style>
      .ui-helper-hidden-accessible {position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0,0,0,0);}
      .ui-selectonemenu label {display: inline-block; width: 292px; min-height: 1em;}
    </style>
    <div id="topPageAnchor"></div><form id="${form}">${gridForm()}</form>
    <script>(${operateChart})(${JSON.stringify(section)},${JSON.stringify(lotField)},${JSON.stringify(anchorAfterReplacement)})</script>`;
}
