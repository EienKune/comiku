import {
  Children,
  isValidElement,
  type ReactElement,
  type ReactNode,
} from "react";

export interface SelectOption {
  value: string;
  label: ReactNode;
  disabled?: boolean;
  group?: string;
}

export type SelectChoices = ReturnType<typeof selectChoices>;

/** Index once for tables where every row uses the same page or work choices. */
export function selectChoices(options: readonly SelectOption[]) {
  return {
    options,
    byValue: new Map(options.map((option, index) => [option.value, index])),
  };
}

function optionText(value: ReactNode): string {
  return Children.toArray(value)
    .map((item) =>
      typeof item === "string" || typeof item === "number" ? item : "",
    )
    .join("");
}

export function selectOptions(children: ReactNode): SelectOption[] {
  const options: SelectOption[] = [];
  function append(nodes: ReactNode, group?: string) {
    Children.forEach(nodes, (child) => {
      if (!isValidElement(child)) return;
      if (child.type === "option") {
        const element = child as ReactElement<{
          value?: string | number;
          disabled?: boolean;
          children?: ReactNode;
        }>;
        options.push({
          value: String(
            element.props.value ?? optionText(element.props.children),
          ),
          label: element.props.children,
          disabled: Boolean(element.props.disabled),
          group,
        });
      } else if (child.type === "optgroup") {
        const element = child as ReactElement<{
          label?: string;
          children?: ReactNode;
        }>;
        append(element.props.children, element.props.label);
      }
    });
  }
  append(children);
  return options;
}
