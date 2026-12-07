import { defineStrings } from "../../lib/i18n";

export const drawerStrings = defineStrings(
  {
    close: "关闭",
    handleLabel: "拖动以关闭",
    unsavedHeading: "放弃未保存的更改？",
    unsavedDescription: "关闭后，当前未保存的修改将不会保留。",
    unsavedDiscard: "放弃修改",
    unsavedKeep: "继续编辑",
  },
  {
    close: "Close",
    handleLabel: "Drag to close",
    unsavedHeading: "Discard unsaved changes?",
    unsavedDescription: "Your unsaved changes will be lost if you close.",
    unsavedDiscard: "Discard",
    unsavedKeep: "Keep editing",
  },
);
