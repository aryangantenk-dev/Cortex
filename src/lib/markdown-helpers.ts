export {
  classifyArtifactKind,
  deriveArtifactTitle,
  formatLanguageLabel,
  isPreviewableKind,
} from "./artifacts";
import { pluralize } from "./dates";

export function pluralizeLines(count: number): string {
  return pluralize(count, "line");
}
