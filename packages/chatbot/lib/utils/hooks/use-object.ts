import type { UseObjectHelpers, UseObjectOptions } from "@ai-sdk/react";
import { useObject as useAiSdkObject } from "@ai-sdk/react";
import { useCallback, useState } from "react";
import type * as z3 from "zod/v3";

export type UseObjectParams<T extends z3.Schema> = UseObjectOptions<T, T>;
export type UseObjectReturn<T> = Omit<UseObjectHelpers<T, T>, "submit"> & {
  input: string;
  handleInputChange: (
    event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>
  ) => void;
  submit: () => void;
  setInput: React.Dispatch<React.SetStateAction<string>>;
  handleSubmit: (e: React.FormEvent) => void;
};

export const useObject = <T extends z3.Schema>(
  args: UseObjectParams<T>
): UseObjectReturn<T> => {
  const { submit: internalSubmit, ...objectResult } = useAiSdkObject({
    ...args,
  });
  const [input, setInput] = useState("");

  const handleInputChange = useCallback(
    (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
      setInput(e.target.value);
    },
    []
  );

  const submit = useCallback(() => {
    internalSubmit(input);
  }, [input, internalSubmit]);

  const handleSubmit = useCallback(
    (e: React.FormEvent) => {
      e.preventDefault();
      submit();
    },
    [submit]
  );

  return {
    ...objectResult,
    input,
    setInput,
    handleInputChange,
    handleSubmit,
    submit,
  };
};
