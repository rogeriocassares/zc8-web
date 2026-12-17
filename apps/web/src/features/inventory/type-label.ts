import { isKnownEquipmentType } from "@zc8/types";
import { t } from "@/i18n";

// D126: a type's label -- from the shared list, else as written.
export const typeLabel = (type: string | null | undefined) => (type ? (isKnownEquipmentType(type) ? t(`inventory.types.${type}`) : type) : "");
