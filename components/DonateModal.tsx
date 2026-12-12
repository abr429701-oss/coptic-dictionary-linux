import React, { useCallback, useState } from "react";
import {
  Modal,
  View,
  Text,
  ScrollView,
  TouchableOpacity,
  StyleSheet,
  Linking,
  Platform,
} from "react-native";
import { Feather } from "@expo/vector-icons";
import * as Clipboard from "expo-clipboard";
import { useThemeColors } from "@/hooks/useThemeColors";
import { useLang } from "@/contexts/LanguageContext";
import { DONATE } from "@/constants/donate";
import { logActivity } from "@/hooks/useUserTracking";

/**
 * Donate panel — the same three routes the site's downloads page offers:
 * InstaPay from Egypt, Ko-fi from outside Egypt, and the Grey bank cards in USD, GBP and EUR.
 */
async function copyToClipboard(text: string): Promise<boolean> {
  try {
    if (Platform.OS === "web" && typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // fall through to expo-clipboard
  }
  try {
    await Clipboard.setStringAsync(text);
    return true;
  } catch {
    return false;
  }
}

export function DonateModal({ visible, onClose }: { visible: boolean; onClose: () => void }) {
  const colors = useThemeColors();
  const { t, isRTL } = useLang();
  const d = t.donate;
  const rowDir = isRTL ? "row-reverse" : "row";
  const textAlign = isRTL ? "right" : "left";
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const handleCopy = useCallback(async (key: string, value: string) => {
    const ok = await copyToClipboard(value);
    if (!ok) return;
    void logActivity("donate_click", undefined, `copy:${key}`);
    setCopiedKey(key);
    setTimeout(() => setCopiedKey((k) => (k === key ? null : k)), 1600);
  }, []);

  const openUrl = useCallback((url: string) => {
    void Linking.openURL(url);
  }, []);

  const Field = ({ id, label, value }: { id: string; label: string; value: string }) => (
    <View style={[styles.field, { flexDirection: rowDir, borderColor: colors.border }]}>
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text style={[styles.fieldLabel, { color: colors.textSecondary, textAlign }]}>{label}</Text>
        <Text selectable style={[styles.fieldValue, { color: colors.text, textAlign }]} numberOfLines={2}>
          {value}
        </Text>
      </View>
      <TouchableOpacity
        accessibilityRole="button"
        accessibilityLabel={`${d.copy} ${label}`}
        onPress={() => handleCopy(id, value)}
        style={[styles.copyBtn, { borderColor: colors.border }]}
        activeOpacity={0.7}
      >
        <Feather name={copiedKey === id ? "check" : "copy"} size={15} color={copiedKey === id ? "#2E7D32" : colors.primary} />
        {copiedKey === id ? <Text style={styles.copiedText}>{d.copied}</Text> : null}
      </TouchableOpacity>
    </View>
  );

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <View style={styles.backdrop}>
        <TouchableOpacity style={StyleSheet.absoluteFill} activeOpacity={1} onPress={onClose} />
        <View style={[styles.card, { backgroundColor: colors.card, borderColor: colors.border }]}>
          <View style={[styles.header, { flexDirection: rowDir }]}>
            <View style={[styles.headerIcon, { backgroundColor: "rgba(139,0,0,0.07)" }]}>
              <Feather name="heart" size={20} color={colors.primary} />
            </View>
            <View style={{ flex: 1, minWidth: 0 }}>
              <Text style={[styles.title, { color: colors.text, textAlign }]}>{d.title}</Text>
              <Text style={[styles.sub, { color: colors.textSecondary, textAlign }]}>{d.sub}</Text>
            </View>
            <TouchableOpacity
              accessibilityRole="button"
              accessibilityLabel={d.close}
              onPress={onClose}
              style={[styles.closeBtn, { borderColor: colors.border }]}
              activeOpacity={0.7}
            >
              <Feather name="x" size={18} color={colors.textSecondary} />
            </TouchableOpacity>
          </View>

          <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={styles.scroll}>
            {/* InstaPay — from Egypt */}
            <View style={[styles.route, { borderColor: colors.border, backgroundColor: colors.cardItem }]}>
              <View style={[styles.routeHead, { flexDirection: rowDir }]}>
                <Text style={[styles.routeTitle, { color: colors.text, textAlign }]}>{d.instapayTitle}</Text>
                <Text style={[styles.routeHint, { color: colors.gold }]}>{d.instapayHint}</Text>
              </View>
              <TouchableOpacity
                style={styles.payBtn}
                onPress={() => openUrl(DONATE.instapayUrl)}
                activeOpacity={0.85}
              >
                <Feather name="arrow-left" size={16} color="#FFFFFF" />
                <Text style={styles.payBtnText}>{d.instapayOpen}</Text>
              </TouchableOpacity>
              <Field id="instapay" label={d.instapayAddress} value={DONATE.instapayAddress} />
            </View>

            {/* Ko-fi — outside Egypt */}
            <View style={[styles.route, { borderColor: colors.border, backgroundColor: colors.cardItem }]}>
              <View style={[styles.routeHead, { flexDirection: rowDir }]}>
                <Text style={[styles.routeTitle, { color: colors.text, textAlign }]}>{d.kofiTitle}</Text>
                <Text style={[styles.routeHint, { color: colors.gold }]}>{d.kofiNote}</Text>
              </View>
              <TouchableOpacity
                style={[styles.payBtn, styles.payBtnGold]}
                onPress={() => openUrl(DONATE.kofiUrl)}
                activeOpacity={0.85}
              >
                <Feather name="external-link" size={16} color="#FFFFFF" />
                <Text style={styles.payBtnText}>{d.kofiOpen}</Text>
              </TouchableOpacity>
            </View>

            <View style={[styles.sepRow, { flexDirection: rowDir }]}>
              <View style={[styles.sepLine, { backgroundColor: colors.border }]} />
              <Text style={[styles.sepText, { color: colors.textSecondary }]}>{d.bankTitle}</Text>
              <View style={[styles.sepLine, { backgroundColor: colors.border }]} />
            </View>

            {DONATE.cards.map((card) => (
              <View
                key={card.cur}
                style={[styles.route, { borderColor: colors.border, backgroundColor: colors.cardItem }]}
              >
                <View style={[styles.routeHead, { flexDirection: rowDir }]}>
                  <Text style={[styles.curCode, { color: colors.primary }]}>{card.cur}</Text>
                  <Text style={[styles.routeHint, { color: colors.textSecondary }]}>{d.currencies[card.cur]}</Text>
                </View>
                <Field id={`${card.cur}-name`} label={d.fields.accountName} value={DONATE.accountName} />
                {card.fields.map((f) => (
                  <Field key={`${card.cur}-${f.key}`} id={`${card.cur}-${f.key}`} label={d.fields[f.key]} value={f.value} />
                ))}
              </View>
            ))}

            <Text style={[styles.note, { color: colors.textSecondary, textAlign }]}>{d.note}</Text>
          </ScrollView>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: "rgba(20,8,4,0.55)",
    alignItems: "center",
    justifyContent: "center",
    padding: 12,
  },
  card: {
    width: "100%",
    maxWidth: 460,
    maxHeight: "88%",
    borderRadius: 18,
    borderWidth: 1,
    overflow: "hidden",
    ...Platform.select({
      web: { boxShadow: "0 24px 44px -26px rgba(74,26,16,0.45)" } as any,
      default: { elevation: 12 },
    }),
  },
  header: {
    alignItems: "flex-start",
    gap: 10,
    paddingHorizontal: 16,
    paddingTop: 16,
    paddingBottom: 10,
  },
  headerIcon: { width: 38, height: 38, borderRadius: 19, alignItems: "center", justifyContent: "center" },
  title: { fontSize: 17, fontFamily: "Cairo_700Bold" },
  sub: { fontSize: 12, lineHeight: 18, marginTop: 3 },
  closeBtn: {
    width: 32,
    height: 32,
    borderRadius: 16,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  scroll: { paddingHorizontal: 16, paddingBottom: 18, gap: 10 },
  route: { borderRadius: 14, borderWidth: 1, padding: 12, gap: 8 },
  routeHead: { alignItems: "center", justifyContent: "space-between", gap: 8 },
  routeTitle: { fontSize: 14, fontFamily: "Cairo_700Bold", flexShrink: 1 },
  routeHint: { fontSize: 11, fontFamily: "Cairo_600SemiBold" },
  curCode: { fontSize: 15, fontFamily: "Cairo_700Bold", letterSpacing: 0.5 },
  payBtn: {
    minHeight: 40,
    borderRadius: 11,
    backgroundColor: "#8B0000",
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    paddingHorizontal: 12,
  },
  payBtnGold: { backgroundColor: "#8A6B1E" },
  payBtnText: { color: "#FFFFFF", fontSize: 13.5, fontFamily: "Cairo_700Bold" },
  field: {
    alignItems: "center",
    gap: 8,
    borderTopWidth: 1,
    paddingTop: 7,
  },
  fieldLabel: { fontSize: 10.5, fontFamily: "Cairo_600SemiBold", opacity: 0.9 },
  fieldValue: { fontSize: 12.5, fontFamily: "Inter_500Medium", marginTop: 1 },
  copyBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    borderWidth: 1,
    borderRadius: 9,
    paddingHorizontal: 8,
    paddingVertical: 5,
  },
  copiedText: { fontSize: 10, fontFamily: "Cairo_600SemiBold", color: "#2E7D32" },
  sepRow: { alignItems: "center", gap: 8, marginTop: 2 },
  sepLine: { flex: 1, height: 1 },
  sepText: { fontSize: 11.5, fontFamily: "Cairo_600SemiBold" },
  note: { fontSize: 11, lineHeight: 17, marginTop: 2, opacity: 0.9 },
});
