import { defineStrings } from "../../lib/i18n";

export const numberFieldStrings = defineStrings(
  {
    decrement: "减少",
    increment: "增加",
    minHint: ({ value }: { value: string }) => `最小 ${value}`,
    maxHint: ({ value }: { value: string }) => `最大 ${value}`,
    atMin: ({ value }: { value: string }) => `已到最小值 ${value}`,
    atMax: ({ value }: { value: string }) => `已到最大值 ${value}`,
  },
  {
    decrement: "Decrease",
    increment: "Increase",
    minHint: ({ value }: { value: string }) => `Min ${value}`,
    maxHint: ({ value }: { value: string }) => `Max ${value}`,
    atMin: ({ value }: { value: string }) => `${value}, minimum`,
    atMax: ({ value }: { value: string }) => `${value}, maximum`,
  },
);
