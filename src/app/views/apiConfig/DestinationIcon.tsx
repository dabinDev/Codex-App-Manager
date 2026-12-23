import type { ApiConfigDestination } from "../../../shared/types";
import codex from "../../assets/products/codex.png";
import traecode from "../../assets/products/trae.png";
import workbuddy from "../../assets/products/workbuddy.png";

const icons: Record<ApiConfigDestination, string> = { codex, traecode, workbuddy };

export function DestinationIcon({ destination }: { destination: ApiConfigDestination }) {
  return <img className="api-destination-icon" data-product={destination} src={icons[destination]} alt="" draggable={false} />;
}
