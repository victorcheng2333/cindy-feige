import React, { useEffect, useMemo, useRef } from "react";
import {
  Animated,
  PanResponder,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
} from "react-native";
import * as Haptics from "expo-haptics";
import { moveAccountId } from "../../../packages/maker-shared/src/quotaAccountsCache";
import {
  brandTitle,
  subtitleOf,
} from "../../../packages/maker-shared/src/subscriptionQuotaAccounts";
import { BrandMark } from "./BrandMarks";
import type { Account } from "./remote";

const GAP = 8;

type Props = {
  accounts: readonly Account[];
  colors: { card: string; lifted: string; line: string; text: string; muted: string };
  onReorder(ids: string[]): void;
  onDragging(dragging: boolean): void;
};

const tick = () =>
  void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});

export function dropIndex(from: number, count: number, offset: number, step: number) {
  return Math.max(0, Math.min(count - 1, from + Math.round(offset / step)));
}

export function AccountSortList(props: Props) {
  return <SortRows key={props.accounts.map((a) => a.id).join("\n")} {...props} />;
}

function SortRows({ accounts, colors, onReorder, onDragging }: Props) {
  const { fontScale } = useWindowDimensions();
  const height = Math.round(56 * Math.max(1, fontScale));
  const step = height + GAP;
  const shifts = useRef(accounts.map(() => new Animated.Value(0))).current;
  const ids = accounts.map((a) => a.id);
  const latest = useRef({ ids, onReorder, onDragging });
  latest.current = { ids, onReorder, onDragging };
  const [lifted, setLifted] = React.useState(-1);

  useEffect(() => () => latest.current.onDragging(false), []);

  const move = (from: number, to: number) => {
    if (from === to || to < 0 || to >= ids.length) return false;
    tick();
    latest.current.onReorder(moveAccountId(latest.current.ids, from, to));
    return true;
  };

  const responders = useMemo(
    () =>
      shifts.map((own, from) => {
        const count = shifts.length;
        let target = from;
        const slide = (to: number) => {
          target = to;
          shifts.forEach((value, index) => {
            if (index === from) return;
            const shift =
              from < index && index <= to ? -step : to <= index && index < from ? step : 0;
            Animated.timing(value, { toValue: shift, duration: 140, useNativeDriver: true }).start();
          });
        };
        const finish = (commit: boolean) => {
          setLifted(-1);
          latest.current.onDragging(false);
          if (commit && move(from, target)) return;
          slide(from);
          Animated.timing(own, { toValue: 0, duration: 140, useNativeDriver: true }).start();
        };
        return PanResponder.create({
          onStartShouldSetPanResponder: () => true,
          onMoveShouldSetPanResponder: () => true,
          onPanResponderTerminationRequest: () => false,
          onPanResponderGrant: () => {
            target = from;
            tick();
            setLifted(from);
            latest.current.onDragging(true);
          },
          onPanResponderMove: (_event, gesture) => {
            const offset = Math.max(-from * step, Math.min((count - 1 - from) * step, gesture.dy));
            own.setValue(offset);
            const to = dropIndex(from, count, offset, step);
            if (to !== target) slide(to);
          },
          onPanResponderRelease: () => finish(true),
          onPanResponderTerminate: () => finish(false),
        });
      }),
    [shifts, step],
  );

  return (
    <View style={{ gap: GAP }}>
      {accounts.map((account, index) => {
        const title = brandTitle(account.service, account);
        const subtitle = subtitleOf(account);
        return (
          <Animated.View
            key={account.id}
            style={[
              styles.row,
              {
                height,
                backgroundColor: lifted === index ? colors.lifted : colors.card,
                borderColor: colors.line,
                zIndex: lifted === index ? 1 : 0,
                transform: [{ translateY: shifts[index]! }],
              },
            ]}
          >
            <BrandMark service={account.service} color={colors.text} size={17} />
            <View style={styles.copy}>
              <View style={styles.title}>
                <Text style={{ color: colors.text, fontSize: 15, fontWeight: "600" }}>{title}</Text>
                {account.plan ? (
                  <Text numberOfLines={1} style={{ color: colors.muted, fontSize: 13, flexShrink: 1 }}>
                    {account.plan}
                  </Text>
                ) : null}
              </View>
              {subtitle ? (
                <Text numberOfLines={1} ellipsizeMode="middle" style={{ color: colors.muted, fontSize: 12.5 }}>
                  {subtitle}
                </Text>
              ) : null}
            </View>
            <View
              {...responders[index]!.panHandlers}
              accessible
              accessibilityRole="adjustable"
              accessibilityLabel={`调整 ${title}${subtitle ? ` (${subtitle})` : ""} 的顺序`}
              accessibilityActions={[{ name: "increment" }, { name: "decrement" }]}
              onAccessibilityAction={(event) =>
                move(index, index + (event.nativeEvent.actionName === "increment" ? 1 : -1))
              }
              style={styles.handle}
            >
              <View style={[styles.grip, { backgroundColor: colors.muted }]} />
              <View style={[styles.grip, { backgroundColor: colors.muted }]} />
              <View style={[styles.grip, { backgroundColor: colors.muted }]} />
            </View>
          </Animated.View>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    borderRadius: 18,
    borderWidth: 1,
    paddingLeft: 18,
  },
  copy: { flex: 1, minWidth: 0 },
  title: { flexDirection: "row", alignItems: "baseline", gap: 8 },
  handle: {
    width: 56,
    alignSelf: "stretch",
    alignItems: "center",
    justifyContent: "center",
    gap: 3.5,
  },
  grip: { width: 16, height: 1.5, borderRadius: 1 },
});
