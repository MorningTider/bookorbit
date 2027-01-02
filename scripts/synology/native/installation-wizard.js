SYNO.SDS.PkgManApp.Custom.JsonpLoader.load({
  default: {
    name: "booklibrary_install",
    render: {
      props: { ...SYNO.SDS.PkgManApp.Custom.useHook.props },
      setup(props) {
        const chinese = _S("lang") === "chs";
        const hook = SYNO.SDS.PkgManApp.Custom.useHook(props);
        const values = Vue.reactive({
          wizard_recover_upgrade: "0",
          wizard_port: "8184",
          wizard_database_url: "",
          wizard_library_root: "/volume1/library",
          wizard_setup_token: "",
        });
        const fields = [
          ["wizard_port", chinese ? "应用端口" : "Application port", false],
          ["wizard_database_url", chinese ? "独立 PostgreSQL 应用连接地址" : "Dedicated PostgreSQL application URL", true],
          ["wizard_library_root", chinese ? "已授权书库根目录" : "Authorized library root", false],
          ["wizard_setup_token", chinese ? "首次设置令牌（至少32个字符，请保存）" : "Initial setup token (32+ characters, keep a copy)", true],
        ];
        function toggleRecovery(event) {
          values.wizard_recover_upgrade = event.target.checked ? "1" : "0";
        }
        function valid() {
          if (values.wizard_recover_upgrade === "1") return true;
          try {
            const db = new URL(values.wizard_database_url);
            return (
              /^\d+$/.test(values.wizard_port) &&
              +values.wizard_port > 1024 &&
              +values.wizard_port < 65536 &&
              ["postgres:", "postgresql:"].includes(db.protocol) &&
              db.hostname === "127.0.0.1" &&
              !!db.port &&
              !!db.username &&
              !!db.password &&
              /^\/bookorbit(?:_[a-z0-9_]+)?$/.test(db.pathname) &&
              values.wizard_library_root.startsWith("/") &&
              values.wizard_setup_token.length >= 32 &&
              values.wizard_setup_token.length <= 256 &&
              !/\s/.test(values.wizard_setup_token)
            );
          } catch {
            return false;
          }
        }
        function checkState(owner) {
          owner = owner || props.getOwner();
          hook.checkState(owner);
          owner.getButton("next").setDisabled(!valid());
        }
        Vue.watchEffect(() => checkState());
        return {
          values,
          fields,
          checkState,
          getNext: hook.getNext,
          getValues: () => (values.wizard_recover_upgrade === "1" ? { wizard_recover_upgrade: "1" } : { ...values }),
          toggleRecovery,
          headline: chinese ? "安装 BookOrbit" : "BookOrbit setup",
          recoveryLabel: chinese ? "恢复中断的升级" : "Resume an interrupted upgrade",
          recoveryDescription: chinese
            ? "仅在升级中断且原配置和升级记录仍保留时使用。请使用原存储空间，确认备份可用。安装程序将核对原数据库并补齐已验证的迁移。"
            : "Use the original volume with the saved settings and upgrade record. Confirm your backup first. BookOrbit will verify the existing database and apply any pending, approved migrations.",
          description: chinese
            ? "请先创建专用空数据库及非管理员应用账号，并在DSM中授予套件账号访问书库的权限。升级已有实例会保留原设置。"
            : "Create a dedicated empty database and restricted application role first. Grant the package account library access in DSM. Existing installations retain their settings.",
        };
      },
      render(h) {
        const recover = this.values.wizard_recover_upgrade === "1";
        return h("pkg-center-step-content", [
          h("label", [
            h("input", { attrs: { type: "checkbox" }, domProps: { checked: recover }, on: { change: this.toggleRecovery } }),
            this.recoveryLabel,
          ]),
          h("p", recover ? this.recoveryDescription : this.description),
          recover
            ? null
            : h(
                "v-form",
                this.fields.map(([key, label, password]) =>
                  h("v-form-item", { key, props: { label, controlFlex: "280px" } }, [
                    h("v-input", {
                      props: { value: this.values[key], type: password ? "password" : "text" },
                      on: {
                        input: (value) => {
                          this.values[key] = value;
                        },
                      },
                    }),
                  ]),
                ),
              ),
        ]);
      },
    },
  },
});
