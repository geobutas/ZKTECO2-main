import React from "react";
import { useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  Animated,
  Button,
  Modal,
  SafeAreaView,
  ScrollView,
  Platform,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
  Image,
} from "react-native";
// AsyncStorage completely removed – no persistence
import * as Notifications from "expo-notifications";
import * as Device from "expo-device";
import Constants from "expo-constants";

const doorOptions = [
  { label: "Door 1", value: 1 },
  { label: "Door 2", value: 2 },
  { label: "Both", value: 3 },
];
const DEFAULT_BASE_URL = "http://192.168.1.40:8091";
const PRESET_IPS = [
  "http://192.168.1.40:8091",
  "http://localhost:8091",
  "http://192.168.1.100:8091",
];

Notifications.setNotificationHandler({
  handleNotification: async () => ({
    shouldShowAlert: true,
    shouldShowBanner: true,
    shouldShowList: true,
    shouldPlaySound: true,
    shouldSetBadge: false,
  }),
});

async function registerForPushNotificationsAsync() {
  if (!Device.isDevice) {
    alert("Use a real device for notifications");
    return;
  }

  const { status: existingStatus } =
    await Notifications.getPermissionsAsync();

  let finalStatus = existingStatus;

  if (existingStatus !== "granted") {
    const { status } =
      await Notifications.requestPermissionsAsync();
    finalStatus = status;
  }

  if (finalStatus !== "granted") {
    alert("Permission denied for notifications");
    return;
  }

  if (Platform.OS === "android") {
    await Notifications.setNotificationChannelAsync("default", {
      name: "default",
      importance: Notifications.AndroidImportance.MAX,
    });
  }

  const tokenData = await Notifications.getExpoPushTokenAsync();
  console.log("Push token:", tokenData.data);
  return tokenData.data;
}

export default function HomeScreen() {
  // ----- IP / Server configuration -----
  const [baseUrl, setBaseUrl] = useState(DEFAULT_BASE_URL);
  const [ipModalVisible, setIpModalVisible] = useState(false);
  const [newIp, setNewIp] = useState(DEFAULT_BASE_URL);

  // ----- Users & UI state -----
  const [users, setUsers] = useState<any[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [lastEnrollment, setLastEnrollment] = useState<string>("");

  const [modalVisible, setModalVisible] = useState(false);
  const [formData, setFormData] = useState({
    pin: "",
    name: "",
    cardno: "",
    door: "",
  });
  const [submitting, setSubmitting] = useState(false);

  // ----- Edit state -----
  const [editingUser, setEditingUser] = useState<any | null>(null);

  // Banner state
  const [banner, setBanner] = useState<{
    message: string;
    type: "success" | "error";
  } | null>(null);
  const bannerOpacity = useRef(new Animated.Value(0)).current;
  const bannerTimeout = useRef<number | null>(null);

  const processedIds = useRef<Set<number>>(new Set());
  const pollInterval = useRef<number | null>(null);

  const [openingDoor, setOpeningDoor] = useState<number | null>(null);

  const [transactions, setTransactions] = useState<any[]>([]);
  const [loadingTx, setLoadingTx] = useState(false);

  // ----- Door Control -----
  const openDoor = async (doorId: number) => {
    setOpeningDoor(doorId);
    try {
      const res = await fetch(`${baseUrl}/api/open_door/${doorId}`, {
        method: "POST",
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      showBanner(data.message || `LOCK${doorId} opening...`, "success");
    } catch (err: any) {
      showBanner(`Failed to open LOCK${doorId}: ${err.message}`, "error");
    } finally {
      setOpeningDoor(null);
    }
  };

  // ----- Show banner -----
  const showBanner = (
    message: string,
    type: "success" | "error" = "success",
  ) => {
    if (bannerTimeout.current) clearTimeout(bannerTimeout.current);
    setBanner({ message, type });
    Animated.timing(bannerOpacity, {
      toValue: 1,
      duration: 300,
      useNativeDriver: true,
    }).start();
    bannerTimeout.current = setTimeout(() => {
      Animated.timing(bannerOpacity, {
        toValue: 0,
        duration: 300,
        useNativeDriver: true,
      }).start(() => setBanner(null));
    }, 2000);
  };

  // ----- Fetch users -----
  const fetchUsers = async () => {
    setError(null);
    try {
      const res = await fetch(`${baseUrl}/api/users`);
      if (!res.ok) throw new Error(`Server error: ${res.status}`);
      const data = await res.json();
      setUsers(data);
    } catch (err: any) {
      setError(err.message);
    }
  };

  // ----- Check for new enrollments -----
  const checkForNewEnrollments = async () => {
    try {
      const res = await fetch(`${baseUrl}/api/enrollments`);
      if (!res.ok) throw new Error("Failed to fetch enrollments");
      const data = await res.json();

      for (const enrollment of data) {
        const id = enrollment.id;
        if (processedIds.current.has(id)) continue;
        if (enrollment.status === "success") {
          processedIds.current.add(id);
          const pin = enrollment.pin;
          const name = enrollment.name || "Unknown";
          await Notifications.scheduleNotificationAsync({
            content: {
              title: "New User Registered",
              body: `${name} (PIN: ${pin})`,
            },
            trigger: null,
          });
          showBanner(`New user registered: ${name} (PIN: ${pin})`, "success");
          setLastEnrollment(`New: ${name} (${pin})`);
          console.log(`New enrollment ${id} detected`);
          fetchUsers();
        } else if (enrollment.status === "failed") {
          processedIds.current.add(id);
          console.warn(`Enrollment ${id} failed`);
        }
      }
    } catch (err) {
      console.error("Polling error:", err);
    }
  };

  // ----- Transactions -----
  const fetchTransactions = async () => {
    setLoadingTx(true);
    try {
      const res = await fetch(`${baseUrl}/api/transactions?limit=50`);
      if (!res.ok) throw new Error("Failed to fetch transactions");
      const data = await res.json();
      setTransactions(data);
    } catch (err: any) {
      showBanner(err.message, "error");
    } finally {
      setLoadingTx(false);
    }
  };

  const syncTransactions = async () => {
    try {
      const res = await fetch(`${baseUrl}/api/sync_transactions`, {
        method: "POST",
      });
      if (!res.ok) throw new Error("Sync request failed");
      showBanner("Transaction sync started. Please wait...", "success");
      setTimeout(fetchTransactions, 5000);
    } catch (err: any) {
      showBanner(err.message, "error");
    }
  };

  // ----- Add user -----
  const handleAddUser = async () => {
    if (
      !formData.pin.trim() ||
      !formData.name.trim() ||
      !formData.cardno.trim()
    ) {
      showBanner("PIN, Name, and Card Number are required.", "error");
      return;
    }

    setSubmitting(true);
    try {
      const doorId = parseInt(formData.door.trim()) || 0;
      const payload = {
        pin: formData.pin.trim(),
        name: formData.name.trim(),
        cardno: formData.cardno.trim(),
        password: "",
        grp: 0,
        starttime: 0,
        endtime: 0,
        superauthorize: 0,
        disable: 0,
        firstname: "",
        lastname: "",
        funswitch: 0,
        personalvs: 0,
        losscardflag: 0,
        cardtype: 0,
        timezoneid: 1,
        doorid: doorId,
        devid: 0,
      };

      const res = await fetch(`${baseUrl}/api/enroll`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });

      if (!res.ok) {
        const errText = await res.text();
        throw new Error(`Server error (${res.status}): ${errText}`);
      }

      await res.json();
      showBanner(`User ${formData.name} queued for enrollment.`, "success");
      setModalVisible(false);
      resetForm();
      fetchUsers();
      setTimeout(checkForNewEnrollments, 1000);
    } catch (err: any) {
      showBanner(err.message, "error");
    } finally {
      setSubmitting(false);
    }
  };

  // ----- Update user (PUT) -----
  const updateUser = async () => {
    if (!editingUser) return;

    const doorId = parseInt(formData.door.trim()) || 0;
    const payload = {
      name: formData.name.trim(),
      cardno: parseInt(formData.cardno.trim()) || 0,
      doorid: doorId,
    };

    try {
      const res = await fetch(`${baseUrl}/api/users/${editingUser.pin}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      showBanner(`User ${formData.name} updated.`, "success");
      setModalVisible(false);
      setEditingUser(null);
      resetForm();
      fetchUsers();
    } catch (err: any) {
      showBanner(`Update failed: ${err.message}`, "error");
    }
  };

  // ----- Reset form -----
  const resetForm = () => {
    setFormData({ pin: "", name: "", cardno: "", door: "" });
  };

  // ----- Delete user -----
  const handleDeleteUser = (pin: string, name: string) => {
    Alert.alert(
      "Confirm Delete",
      `Are you sure you want to delete user "${name}" (PIN: ${pin})?`,
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Delete",
          style: "destructive",
          onPress: async () => {
            try {
              const res = await fetch(`${baseUrl}/api/users/${pin}`, {
                method: "DELETE",
              });
              if (!res.ok) throw new Error(`Server error: ${res.status}`);
              showBanner(`User ${name} deleted.`, "success");
              fetchUsers();
            } catch (err: any) {
              showBanner(err.message, "error");
            }
          },
        },
      ],
    );
  };

  // ----- No AsyncStorage: IP change is session-only -----
  const applyIp = (ip: string) => {
    if (ip.trim()) {
      setBaseUrl(ip.trim());
      setNewIp(ip.trim());
      setIpModalVisible(false);
      showBanner("IP address updated (session only)", "success");
      fetchUsers();
    } else {
      showBanner("Please enter a valid IP", "error");
    }
  };

  // ----- Mount: register for notifications and start polling -----
  useEffect(() => {
    registerForPushNotificationsAsync();

    fetchUsers();
    checkForNewEnrollments();

    pollInterval.current = setInterval(checkForNewEnrollments, 10000);
    const txInterval = setInterval(fetchTransactions, 15000);

    return () => {
      clearInterval(pollInterval.current!);
      clearInterval(txInterval);
      if (bannerTimeout.current) clearTimeout(bannerTimeout.current);
    };
  }, [baseUrl]); // re‑fetch when baseUrl changes

  // ----- Render -----
  return (
    <SafeAreaView style={styles.safeArea}>
      {/* Banner overlay */}
      {banner && (
        <Animated.View
          style={[
            styles.banner,
            {
              opacity: bannerOpacity,
              backgroundColor:
                banner.type === "success" ? "#4caf50" : "#f44336",
            },
          ]}
        >
          <Text style={styles.bannerText}>{banner.message}</Text>
        </Animated.View>
      )}

      {/* Header with settings gear */}
      <View style={styles.headerRow}>
        <Text style={styles.mainTitle}>BarrierPal</Text>
        <TouchableOpacity
          style={styles.settingsButton}
          onPress={() => setIpModalVisible(true)}
        >
          <Image
            source={require("../../assets/images/gearwhite.png")}
            style={styles.SettingsIcon}
          />
        </TouchableOpacity>
      </View>

      <ScrollView contentContainerStyle={styles.scrollContent}>
        <Text style={styles.title}>Users</Text>

        {error && <Text style={styles.error}>Error: {error}</Text>}

        {users.length === 0 ? (
          <Text style={styles.placeholder}>No users found</Text>
        ) : (
          users.map((user, index) => (
            <View key={index} style={styles.userCard}>
              <View style={styles.userInfo}>
                <View style={styles.row}>
                  <Text style={styles.infolabel}>Name</Text>
                  <Text style={styles.infovalue}>{user.name}</Text>
                </View>
                <View style={styles.row}>
                  <Text style={styles.infolabel}>PIN</Text>
                  <Text style={styles.infovalue}>{user.pin}</Text>
                </View>
                <View style={styles.row}>
                  <Text style={styles.infolabel}>Card No.</Text>
                  <Text style={styles.infovalue}>{user.cardno}</Text>
                </View>
              </View>

              {/* Action buttons - vertical column */}
              <View style={styles.actionButtons}>
                <TouchableOpacity
                  style={styles.actionButton}
                  onPress={() => {
                    setEditingUser(user);
                    setFormData({
                      pin: user.pin,
                      name: user.name,
                      cardno: String(user.cardno || ""),
                      door: String(user.doorid || 0),
                    });
                    setModalVisible(true);
                  }}
                >
                  <Image
                    source={require("../../assets/images/edit.png")}
                    style={styles.actionIcon}
                  />
                </TouchableOpacity>
                <TouchableOpacity
                  style={styles.actionButton}
                  onPress={() => handleDeleteUser(user.pin, user.name)}
                >
                  <Image
                    source={require("../../assets/images/delete.png")}
                    style={styles.actionIcon}
                  />
                </TouchableOpacity>
              </View>
            </View>
          ))
        )}

        <View style={styles.doorRow}>
          <TouchableOpacity
            style={[styles.doorButton, styles.doorButton1]}
            onPress={() => openDoor(1)}
            disabled={openingDoor !== null}
          >
            <Text style={styles.doorButtonText}>
              {openingDoor === 1 ? "Opening..." : "Open Door 1"}
            </Text>
          </TouchableOpacity>
          <TouchableOpacity
            style={[styles.doorButton, styles.doorButton2]}
            onPress={() => openDoor(2)}
            disabled={openingDoor !== null}
          >
            <Text style={styles.doorButtonText}>
              {openingDoor === 2 ? "Opening..." : "Open Door 2"}
            </Text>
          </TouchableOpacity>
        </View>

        <View style={styles.buttonRow}>
          <View style={styles.buttonWrapper}>
            <Button title="Refresh Users" onPress={fetchUsers} color="#2196F3" />
          </View>
          <View style={styles.buttonWrapper}>
            <Button title="Add User" onPress={() => setModalVisible(true)} color="#4CAF50" />
          </View>
        </View>

        {/* Transactions section */}
        <View style={styles.sectionHeader}>
          <Text style={styles.sectionTitle}>Recent Transactions</Text>
          <TouchableOpacity style={styles.syncButton} onPress={syncTransactions}>
            <Text style={styles.syncButtonText}>Sync</Text>
          </TouchableOpacity>
        </View>

        {loadingTx ? (
          <ActivityIndicator size="small" color="#0000ff" />
        ) : transactions.length === 0 ? (
          <Text style={styles.placeholder}>No transactions found.</Text>
        ) : (
          transactions.map((tx, index) => (
            <View key={index} style={styles.txCard}>
              <Text style={styles.txTime}>{tx.event_time || "—"}</Text>
              <View style={styles.txDetails}>
                <Text>PIN: {tx.pin || "—"}</Text>
                <Text>Event: {tx.event_code || "—"}</Text>
                <Text>Verify: {tx.verify_mode || "—"}</Text>
              </View>
            </View>
          ))
        )}
      </ScrollView>

      {/* Modal for Add / Edit user */}
      <Modal
        animationType="slide"
        transparent={true}
        visible={modalVisible}
        onRequestClose={() => {
          setModalVisible(false);
          setEditingUser(null);
          resetForm();
        }}
      >
        <View style={styles.modalOverlay}>
          <View style={styles.modalContent}>
            <Text style={styles.modalTitle}>
              {editingUser ? "Edit User" : "Add New User"}
            </Text>

            <Text style={styles.label}>PIN (required)</Text>
            <TextInput
              style={[styles.input, editingUser && styles.inputDisabled]}
              placeholder="Enter PIN"
              value={formData.pin}
              editable={!editingUser}
              onChangeText={(text) =>
                setFormData({ ...formData, pin: text.replace(/[^0-9]/g, "") })
              }
            />

            <Text style={styles.label}>Name (required)</Text>
            <TextInput
              style={styles.input}
              placeholder="Enter full name"
              value={formData.name}
              onChangeText={(text) => setFormData({ ...formData, name: text })}
            />

            <Text style={styles.label}>Card Number (required)</Text>
            <TextInput
              style={styles.input}
              placeholder="Enter card number"
              value={formData.cardno}
              onChangeText={(text) =>
                setFormData({ ...formData, cardno: text.replace(/[^0-9]/g, "") })
              }
            />

            <Text style={styles.label}>Door</Text>
            <View style={styles.dropdown}>
              {doorOptions.map((option) => (
                <TouchableOpacity
                  key={option.value}
                  style={[
                    styles.dropdownOption,
                    Number(formData.door) === option.value &&
                      styles.dropdownSelected,
                  ]}
                  onPress={() =>
                    setFormData({ ...formData, door: String(option.value) })
                  }
                >
                  <Text>{option.label}</Text>
                </TouchableOpacity>
              ))}
            </View>

            {submitting ? (
              <ActivityIndicator size="large" color="#0000ff" />
            ) : (
              <View style={styles.modalButtons}>
                <Button
                  title="Cancel"
                  onPress={() => {
                    setModalVisible(false);
                    setEditingUser(null);
                    resetForm();
                  }}
                  color="#888"
                />
                <Button
                  title={editingUser ? "Update" : "Submit"}
                  onPress={editingUser ? updateUser : handleAddUser}
                />
              </View>
            )}
          </View>
        </View>
      </Modal>

      {/* Modal for IP configuration */}
      <Modal
        animationType="slide"
        transparent={true}
        visible={ipModalVisible}
        onRequestClose={() => {
          setNewIp(baseUrl);
          setIpModalVisible(false);
        }}
      >
        <View style={styles.modalOverlay}>
          <View style={styles.modalContent}>
            <Text style={styles.modalTitle}>Server IP Address</Text>

            <Text style={styles.label}>Current: {baseUrl}</Text>

            <Text style={styles.label}>Presets</Text>
            <View style={styles.presetContainer}>
              {PRESET_IPS.map((ip) => (
                <TouchableOpacity
                  key={ip}
                  style={[
                    styles.presetButton,
                    ip === newIp && styles.presetSelected,
                  ]}
                  onPress={() => setNewIp(ip)}
                >
                  <Text style={styles.presetButtonText}>{ip}</Text>
                </TouchableOpacity>
              ))}
            </View>

            <Text style={styles.label}>Custom IP:Port</Text>
            <TextInput
              style={styles.input}
              placeholder="e.g. http://192.168.1.100:8091"
              value={newIp}
              onChangeText={setNewIp}
              autoCapitalize="none"
            />

            <View style={styles.modalButtons}>
              <Button
                title="Cancel"
                onPress={() => {
                  setNewIp(baseUrl);
                  setIpModalVisible(false);
                }}
                color="#888"
              />
              <Button
                title="Apply"
                onPress={() => applyIp(newIp)}
              />
            </View>
          </View>
        </View>
      </Modal>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeArea: {
    flex: 1,
    backgroundColor: "#f5f5f5",
  },
  headerRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    backgroundColor: "#0051c2",
    paddingRight: 20,
  },
  mainTitle: {
    fontSize: 30,
    fontWeight: "bold",
    paddingVertical: 30,
    paddingLeft: 20,
    paddingBottom: 10,
    color: "white",
  },
  settingsButton: {
    padding: 8,
  },
  SettingsIcon: {
    width: 50,
    height: 50,
    marginTop: 20,
    resizeMode: "contain",
  },
  scrollContent: {
    padding: 20,
    flexGrow: 1,
  },
  title: {
    fontSize: 20,
    fontWeight: "bold",
    marginBottom: 2,
  },
  error: {
    color: "red",
    marginBottom: 12,
  },
  placeholder: {
    fontSize: 16,
    color: "#666",
    marginBottom: 12,
  },
  userCard: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    padding: 20,
    borderBottomWidth: 1,
    borderColor: "#ddd",
    backgroundColor: "#fff",
  },
  userInfo: {
    flex: 1,
  },
  actionButtons: {
    flexDirection: "column",   // vertical stack
    alignItems: "center",
    marginLeft: 10,
  },
  actionButton: {
    paddingVertical: 4,
    paddingHorizontal: 4,
  },
  actionIcon: {
    width: 23,
    height: 23,
    margin: 5,
    resizeMode: "contain",
  },
  buttonRow: {
    flexDirection: "row",
    justifyContent: "center",
    marginVertical: 10,
  },
  buttonWrapper: {
    flex: 1,
    marginHorizontal: 10,
    maxWidth: 150,
  },
  lastEnrollment: {
    marginTop: 10,
    fontSize: 14,
    color: "green",
    fontWeight: "500",
  },
  modalOverlay: {
    flex: 1,
    justifyContent: "center",
    alignItems: "center",
    backgroundColor: "rgba(0,0,0,0.5)",
  },
  modalContent: {
    width: "85%",
    backgroundColor: "#fff",
    borderRadius: 10,
    padding: 20,
    alignItems: "stretch",
  },
  modalTitle: {
    fontSize: 18,
    fontWeight: "bold",
    marginBottom: 15,
    textAlign: "center",
  },
  label: {
    fontSize: 14,
    fontWeight: "600",
    marginBottom: 4,
    color: "#333",
  },
  input: {
    borderWidth: 1,
    borderColor: "#ccc",
    borderRadius: 5,
    padding: 10,
    marginBottom: 12,
    fontSize: 16,
    backgroundColor: "#fff",
  },
  inputDisabled: {
    backgroundColor: "#f0f0f0",
    color: "#888",
  },
  modalButtons: {
    flexDirection: "row",
    justifyContent: "space-between",
    marginTop: 10,
  },
  banner: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    padding: 35,
    zIndex: 999,
    alignItems: "center",
  },
  bannerText: {
    color: "#fff",
    fontSize: 16,
    fontWeight: "bold",
    textAlign: "center",
  },
  doorRow: {
    flexDirection: "row",
    justifyContent: "space-around",
    marginVertical: 12,
  },
  doorButton: {
    paddingVertical: 14,
    paddingHorizontal: 20,
    borderRadius: 8,
    flex: 0.45,
    alignItems: "center",
  },
  doorButton1: {
    backgroundColor: "#1565c0",
  },
  doorButton2: {
    backgroundColor: "#1565c0",
  },
  doorButtonText: {
    color: "#fff",
    fontWeight: "bold",
    fontSize: 16,
  },
  sectionHeader: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    marginTop: 20,
    marginBottom: 8,
  },
  sectionTitle: {
    fontSize: 18,
    fontWeight: "bold",
  },
  syncButton: {
    backgroundColor: "#1976d2",
    paddingHorizontal: 14,
    paddingVertical: 6,
    borderRadius: 4,
  },
  syncButtonText: {
    color: "#fff",
    fontWeight: "bold",
  },
  txCard: {
    backgroundColor: "#fff",
    padding: 10,
    borderRadius: 6,
    marginVertical: 4,
    borderWidth: 1,
    borderColor: "#ddd",
  },
  txTime: {
    fontWeight: "600",
    color: "#333",
  },
  txDetails: {
    flexDirection: "row",
    justifyContent: "space-between",
    marginTop: 4,
  },
  row: {
    flexDirection: "row",
    marginBottom: 2,
  },
  infolabel: {
    width: 60,
    marginRight: 10,
    fontWeight: "600",
    color: "#333",
    textAlign: "left",
  },
  infovalue: {
    flex: 1,
    color: "#000",
  },
  dropdown: {
    flexDirection: "row",
    flexWrap: "wrap",
    marginBottom: 12,
  },
  dropdownOption: {
    paddingVertical: 8,
    paddingHorizontal: 12,
    borderWidth: 1,
    borderColor: "#ccc",
    borderRadius: 6,
    marginRight: 8,
    marginBottom: 8,
    backgroundColor: "#fff",
  },
  dropdownSelected: {
    backgroundColor: "#cfe9ff",
    borderColor: "#1976d2",
  },
  presetContainer: {
    flexDirection: "row",
    flexWrap: "wrap",
    marginBottom: 12,
  },
  presetButton: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 4,
    borderWidth: 1,
    borderColor: "#ccc",
    marginRight: 8,
    marginBottom: 8,
    backgroundColor: "#f0f0f0",
  },
  presetSelected: {
    backgroundColor: "#cfe9ff",
    borderColor: "#1976d2",
  },
  presetButtonText: {
    fontSize: 14,
  },
});