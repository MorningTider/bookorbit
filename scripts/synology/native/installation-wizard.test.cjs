const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const test = require("node:test");
const source = fs.readFileSync(path.join(__dirname, "installation-wizard.js"), "utf8");

test("DSM wizard exports validated settings through the official JSONP hook", () => {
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
  const state = loaded.default.render.setup({ getOwner: () => owner });
  assert.equal(disabled, true);
  Object.assign(state.values, { wizard_database_url: "postgresql://app:password@127.0.0.1:5544/bookorbit_user", wizard_setup_token: "t".repeat(40) });
  state.checkState();
  assert.equal(disabled, false);
  assert.equal(state.getValues().wizard_port, "8184");
  state.values.wizard_port = "443";
  state.checkState();
  assert.equal(disabled, true);
  const wizard = JSON.parse(fs.readFileSync(path.join(__dirname, "spk/WIZARD_UIFILES/install_uifile"), "utf8"));
  assert.equal(wizard[0].custom_render_name, loaded.default.name);
  assert.equal(wizard[0].custom_render_fn, source);
});
