import { useEffect, useRef, useState } from "react";
import { Slider } from "./slider";
import type { SliderProps } from "@radix-ui/react-slider";

interface CommittedSliderProps extends Omit<SliderProps, "value" | "onValueChange" | "onValueCommit"> {
  value: number;
  onCommit: (value: number) => void;
}

export function CommittedSlider({ value, onCommit, ...props }: CommittedSliderProps) {
  const [localValue, setLocalValue] = useState(value);
  const draggingRef = useRef(false);
  useEffect(() => {
    if (!draggingRef.current) setLocalValue(value);
  }, [value]);

  return (
    <Slider
      {...props}
      value={[localValue]}
      onValueChange={([next]) => {
        draggingRef.current = true;
        setLocalValue(next);
      }}
      onValueCommit={([next]) => {
        draggingRef.current = false;
        setLocalValue(next);
        onCommit(next);
      }}
    />
  );
}
