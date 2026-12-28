import logoIcon from "@/assets/icons/logo.webp";
import logoRedIcon from "@/assets/icons/logo-red.webp";
import singboxIcon from "@/assets/icons/sing-box.webp";
import clashIcon from "@/assets/icons/clash.webp";
import egernIcon from "@/assets/icons/egern.webp";
import clashMetaIcon from "@/assets/icons/clashmeta.webp";
import loonIcon from "@/assets/icons/loon.webp";
import quanxIcon from "@/assets/icons/quanx.webp";
import shadowRocketIcon from "@/assets/icons/shadowrocket.webp";
import surfboardIcon from "@/assets/icons/surfboard.webp";
import stashIcon from "@/assets/icons/stash.webp";
import surgeIcon from "@/assets/icons/surge.webp";
import surgeMacIcon from "@/assets/icons/surgeformac_text.webp";
import v2rayIcon from "@/assets/icons/v2ray.webp";
import singboxColorIcon from "@/assets/icons/sing-box_color.webp";
import clashColorIcon from "@/assets/icons/clash_color.webp";
import egernColorIcon from "@/assets/icons/egern_color.webp";
import clashMetaColorIcon from "@/assets/icons/clashmeta_color.webp";
import loonColorIcon from "@/assets/icons/loon_color.webp";
import quanxColorIcon from "@/assets/icons/quanx_color.webp";
import shadowRocketColorIcon from "@/assets/icons/shadowrocket_color.webp";
import surfboardColorIcon from "@/assets/icons/surfboard_color.webp";
import stashColorIcon from "@/assets/icons/stash_color.webp";
import surgeColorIcon from "@/assets/icons/surge_color.webp";
import surgeMacColorIcon from "@/assets/icons/surgeformac_text_color.webp";
import v2rayColorIcon from "@/assets/icons/v2ray_color.webp";

interface ArtifactIconLike {
  icon?: string | null;
  isIconColor?: boolean | null;
  type?: string | null;
  platform?: string | null;
}

interface ResolveArtifactIconOptions {
  artifact?: ArtifactIconLike | null;
  isDefaultIcon?: boolean;
  sourceIcon?: string | null;
}

export const resolveArtifactIcon = ({
  artifact,
  isDefaultIcon = false,
  sourceIcon,
}: ResolveArtifactIconOptions) => {
  const fallbackIcon = isDefaultIcon ? logoIcon : logoRedIcon;

  if (!artifact) {
    return fallbackIcon;
  }

  if (artifact.icon) {
    return artifact.icon;
  }

  const isIconColor = artifact.isIconColor !== false;
  let platform = String(artifact.platform ?? "");

  if (artifact.type === "file") {
    if (sourceIcon) {
      return sourceIcon;
    }
    platform = "";
  }

  switch (platform) {
    case "Surge":
      return isIconColor ? surgeColorIcon : surgeIcon;
    case "SurgeMac":
      return isIconColor ? surgeMacColorIcon : surgeMacIcon;
    case "QX":
      return isIconColor ? quanxColorIcon : quanxIcon;
    case "Loon":
      return isIconColor ? loonColorIcon : loonIcon;
    case "Egern":
      return isIconColor ? egernColorIcon : egernIcon;
    case "Clash":
      return isIconColor ? clashColorIcon : clashIcon;
    case "ClashMeta":
      return isIconColor ? clashMetaColorIcon : clashMetaIcon;
    case "Stash":
      return isIconColor ? stashColorIcon : stashIcon;
    case "ShadowRocket":
      return isIconColor ? shadowRocketColorIcon : shadowRocketIcon;
    case "V2Ray":
      return isIconColor ? v2rayColorIcon : v2rayIcon;
    case "sing-box":
      return isIconColor ? singboxColorIcon : singboxIcon;
    case "Surfboard":
      return isIconColor ? surfboardColorIcon : surfboardIcon;
    default:
      return fallbackIcon;
  }
};
