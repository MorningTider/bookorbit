const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const test = require("node:test");
const source = fs.readFileSync(path.join(__dirname, "installation-wizard.js"), "utf8");

function setupWizard() {
  let loaded;
  let disabled;
  const owner = {
    getButton: () => ({
      setDisabled: (value) => {
        disabled = value;
      },
    }),
  };
  const hook = () => ({ getNext() {}, checkState() {} });
  hook.props = {};
  vm.runInNewContext(source, {
    URL,
    _S: () => "chs",
    Vue: { reactive: (x) => x, watchEffect: (fn) => fn() },
    SYNO: {
      SDS: {
        PkgManApp: {
          Custom: {
            useHook: hook,
            JsonpLoader: {
              load: (value) => {
                loaded = value;
              },
            },
          },
        },
      },
    },
  });
  const component = loaded.default.render;
  const state = component.setup({ getOwner: () => owner });
  const render = () => component.render.call(state, (tag, options, children) => ({ tag, options, children: children || options }));
  return { state, render, name: loaded.default.name, disabled: () => disabled };
}

test("DSM wizard exports validated settings through the official JSONP hook", () => {
  const { state, name, disabled } = setupWizard();
  assert.equal(disabled(), true);
  Object.assign(state.values, { wizard_database_url: "postgresql://app:password@127.0.0.1:5544/bookorbit_user", wizard_setup_token: "t".repeat(40) });
  state.checkState();
  assert.equal(disabled(), false);
  assert.equal(state.getValues().wizard_port, "8184");
  state.values.wizard_port = "443";
  state.checkState();
  assert.equal(disabled(), true);
  const wizard = JSON.parse(fs.readFileSync(path.join(__dirname, "spk/WIZARD_UIFILES/install_uifile"), "utf8"));
  assert.equal(wizard[0].custom_render_name, name);
  assert.equal(wizard[0].custom_render_fn, source);
});

test("interrupted upgrades use only the saved configuration and send no new database credentials", () => {
  const { state, disabled, render } = setupWizard();
  const checkbox = () => render().children[0].children[0];
  assert.equal(checkbox().options.domProps.checked, false);
  assert.equal(render().children[2].tag, "v-form");
  state.values.wizard_setup_token = "partial";
  checkbox().options.on.change({ target: { checked: true } });
  state.checkState();
  assert.equal(disabled(), false);
  assert.equal(checkbox().options.domProps.checked, true);
  assert.equal(render().children[2], null);
  assert.deepEqual({ ...state.getValues() }, { wizard_recover_upgrade: "1" });
  checkbox().options.on.change({ target: { checked: false } });
  state.checkState();
  assert.equal(disabled(), true);
  assert.equal(state.getValues().wizard_recover_upgrade, "0");
});
