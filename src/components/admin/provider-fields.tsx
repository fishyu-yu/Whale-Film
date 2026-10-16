import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import type { ProviderField } from "@/server/providers/types";

/** Renders a provider's settings fields. Secret values are never echoed back. */
export function ProviderFields({
  fields,
  values = {},
  hasSecrets = false,
}: {
  fields: ProviderField[];
  values?: Record<string, unknown>;
  hasSecrets?: boolean;
}) {
  if (fields.length === 0) return <p className="text-sm text-muted-foreground">该提供方无需额外配置。</p>;
  return (
    <div className="grid gap-4 md:grid-cols-2">
      {fields.map((f) => (
        <div key={f.name} className="space-y-1.5">
          <Label htmlFor={f.name}>
            {f.label}
            {f.required && !(f.secret && hasSecrets) ? " *" : ""}
          </Label>
          <Input
            id={f.name}
            name={f.name}
            type={f.secret ? "password" : "text"}
            autoComplete="off"
            required={f.required && !(f.secret && hasSecrets)}
            placeholder={f.secret && hasSecrets ? "已保存（留空保持不变）" : f.placeholder}
            defaultValue={f.secret ? undefined : values[f.name] != null ? String(values[f.name]) : undefined}
          />
          {f.help && <p className="text-xs text-muted-foreground">{f.help}</p>}
        </div>
      ))}
    </div>
  );
}
