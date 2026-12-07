import { defineStrings } from "../../lib/i18n";

export const passwordFieldStrings = defineStrings(
  {
    saved: "已保存密码，可直接提交；输入新密码将替换原密码。",
    savedSecret: "已保存密钥，可直接提交；输入新密钥将替换原密钥。",
    hide: "隐藏密码",
    show: "显示密码",
    hideSecret: "隐藏密钥",
    showSecret: "显示密钥",
    capsLock: "大写锁定已开启",
  },
  {
    saved: "A password is saved. Submit as is, or enter a new one to replace it.",
    savedSecret: "A secret is saved. Submit as is, or enter a new one to replace it.",
    hide: "Hide password",
    show: "Show password",
    hideSecret: "Hide secret",
    showSecret: "Show secret",
    capsLock: "Caps Lock is on",
  },
);
